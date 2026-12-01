import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import net from 'node:net';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { renderFrames } from './render.js';
import { resolveOutputDimensions } from './public/render-settings.js';
import { resolveAppFfmpegPath, resolveFfprobePath } from './media-tools.js';
import { getSfxLibrary, getSfxLibraryPath } from './audio-library.js';
import { getVideoDuration, mixAudioIntoVideo, resolveAudioTracks } from './audio-mixer.js';
import {
  closeHyperFramesService,
  getHyperFramesDownload,
  getHyperFramesJob,
  sanitizeOutputFilename,
  startHyperFramesPreviewServer,
  startHyperFramesRender,
  validateHyperFramesProject
} from './hyperframes-service.js';

const execFileAsync = promisify(execFile);
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const outputDir = path.join(rootDir, 'output');
const ffmpegPath = resolveAppFfmpegPath();
const audioUploadDir = path.join(os.tmpdir(), 'frameforge-audio-uploads');
const voiceServiceDir = path.join(rootDir, 'voice-service');
let voiceServicePort = Number(process.env.FRAMEFORGE_VOICE_PORT || 8765);
let voiceServiceProcess;
const audioExtensions = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.aif', '.aiff', '.opus', '.webm']);
const hyperFramesUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 16, fields: 3, fieldSize: 1_000_000 }
});
const audioUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, audioUploadDir),
    filename: (_req, file, callback) => callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 16, fields: 8, fieldSize: 1_000_000 },
  fileFilter: (_req, file, callback) => {
    if (audioExtensions.has(path.extname(file.originalname).toLowerCase())) callback(null, true);
    else callback(Object.assign(new Error('Use WAV, MP3, OGG, M4A, AAC, FLAC, AIFF, Opus, or WebM audio.'), { status: 400 }));
  }
});
export const app = express();
const port = Number(process.env.PORT || 3000);
let activePort = port;
let renderInProgress = false;
let renderProgress = { status: 'idle', stage: 'Ready to render', completed: 0, total: 0, percent: 0 };
let encoderStatusPromise;

const hardwareEncoders = [
  { codec: 'h264_nvenc', label: 'NVIDIA NVENC' },
  { codec: 'h264_amf', label: 'AMD AMF' }
];

function encoderLabel(codec) {
  return hardwareEncoders.find((encoder) => encoder.codec === codec)?.label || 'CPU';
}

function encodeWithProgress(args, duration, encoder, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let pending = '';
    let settled = false;
    const timeout = setTimeout(() => child.kill(), 120000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) {
        const [key, value] = line.split('=');
        if (key === 'out_time_us' && Number.isFinite(Number(value))) {
          const encoded = Number(value) / 1_000_000;
          const percent = 92 + Math.min(7, Math.floor(encoded / duration * 7));
          onProgress({ stage: `Encoding with ${encoderLabel(encoder)}`, percent });
        }
      }
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-16000); });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `FFmpeg exited with ${code ?? signal}.`));
    });
  });
}

await fs.mkdir(outputDir, { recursive: true });
await fs.mkdir(audioUploadDir, { recursive: true });
app.use((req, res, next) => {
  if (req.path.startsWith('/node_modules/three/')) res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use('/node_modules', express.static(path.join(rootDir, 'node_modules')));
app.get('/hyperframes', (_req, res) => res.sendFile(path.join(rootDir, 'public', 'hyperframes.html')));
app.get('/voice-studio', (_req, res) => res.sendFile(path.join(rootDir, 'public', 'voice-studio.html')));
app.get('/voice-service/README.md', (_req, res) => res.sendFile(path.join(voiceServiceDir, 'README.md')));
app.use('/api/voice', async (req, res) => {
  try {
    const upstreamUrl = `http://127.0.0.1:${voiceServicePort}${req.originalUrl.replace(/^\/api\/voice/, '')}`;
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers['x-voice-session']) headers['x-voice-session'] = req.headers['x-voice-session'];
    const options = { method: req.method, headers, redirect: 'error' };
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.is('application/json')) {
        options.body = JSON.stringify(req.body ?? {});
        headers['content-type'] = 'application/json';
      } else {
        options.body = Readable.toWeb(req);
        options.duplex = 'half';
      }
    }
    const upstream = await fetch(upstreamUrl, options);
    res.status(upstream.status);
    for (const name of ['content-type', 'content-disposition', 'cache-control']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res);
    else res.end();
  } catch (error) {
    res.status(503).json({ error: `Voice Studio's local inference service is not running. Set up the optional Python voice service, then restart Frameforge. ${error.code === 'ECONNREFUSED' ? '' : error.message}`.trim() });
  }
});
app.get('/api/audio/sfx', async (_req, res, next) => {
  try {
    const tracks = await getSfxLibrary({ refresh: true });
    res.json({ tracks, count: tracks.length, maximum: 5000 });
  } catch (error) { next(error); }
});
app.get('/api/audio/sfx/:id', async (req, res, next) => {
  try {
    const filePath = await getSfxLibraryPath(req.params.id);
    if (!filePath) return res.status(404).json({ error: 'That sound effect is no longer in the configured library.' });
    return res.sendFile(filePath, { acceptRanges: true }, (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});
app.post('/api/hyperframes/validate', hyperFramesUpload.array('assets', 16), async (req, res, next) => {
  try {
    const result = await validateHyperFramesProject(req.body || {}, req.files || []);
    res.json(result);
  } catch (error) { next(error); }
});
app.post('/api/hyperframes/render', audioUpload.array('audioFiles', 16), async (req, res, next) => {
  try {
    if ((req.files || []).reduce((sum, file) => sum + file.size, 0) > 250 * 1024 * 1024) {
      const error = new Error('Uploaded audio tracks must be smaller than 250 MB total.');
      error.status = 413;
      throw error;
    }
    const filename = sanitizeOutputFilename(req.body?.filename);
    const result = await startHyperFramesRender({
      jobId: String(req.body?.jobId || ''), filename,
      quality: String(req.body?.quality || 'looks'),
      resolution: req.body?.resolution ? String(req.body.resolution) : null,
      audioTracks: req.body?.audioTracks || [], audioFiles: req.files || []
    });
    res.status(202).json(result);
  } catch (error) { next(error); }
  finally { await Promise.all((req.files || []).map((file) => fs.rm(file.path, { force: true }).catch(() => {}))); }
});
app.get('/api/hyperframes/jobs/:jobId', (req, res) => {
  const job = getHyperFramesJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'HyperFrames job was not found or has expired.' });
  return res.json(job);
});
app.get('/api/hyperframes/downloads/:jobId', (req, res, next) => {
  const download = getHyperFramesDownload(req.params.jobId);
  if (!download) return res.status(404).json({ error: 'This HyperFrames render is not ready to download.' });
  return res.download(download.path, download.filename, (error) => {
    if (error && !res.headersSent) next(error);
  });
});
app.use(express.static(path.join(rootDir, 'public')));
app.use('/output', express.static(outputDir, { fallthrough: false, dotfiles: 'deny' }));

function validateRenderRequest(body) {
  if (!body || typeof body.code !== 'string' || body.code.trim().length === 0) return 'Add some scene code before rendering.';
  if (body.code.length > 1_000_000) return 'Scene code must be smaller than 1 MB.';
  const { fps = 30, duration = 3 } = body;
  let { width = 1280, height = 720 } = body;
  if (body.quality !== undefined || body.aspectRatio !== undefined) {
    if (body.quality === undefined || body.aspectRatio === undefined) return 'Choose both output quality and aspect ratio.';
    try {
      ({ width, height } = resolveOutputDimensions(body.quality, body.aspectRatio));
    } catch (error) {
      return error.message;
    }
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) return 'FPS must be an integer from 1 to 60.';
  if (!Number.isFinite(duration) || duration < 1 || duration > 60) return 'Duration must be between 1 and 60 seconds.';
  if (!Number.isInteger(width) || width < 2 || width > 3840 || width % 2 !== 0) return 'Width must be an even integer from 2 to 3840.';
  if (!Number.isInteger(height) || height < 2 || height > 3840 || height % 2 !== 0) return 'Height must be an even integer from 2 to 3840.';
  return null;
}

function getHardwareEncoderStatus() {
  if (!encoderStatusPromise) {
    encoderStatusPromise = Promise.all(hardwareEncoders.map(async ({ codec, label }) => {
      try {
        await execFileAsync(ffmpegPath, [
          '-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=1',
          '-frames:v', '1', '-c:v', codec, '-f', 'null', '-'
        ], { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 });
        return { codec, label, available: true };
      } catch (error) {
        return { codec, label, available: false, reason: error.message };
      }
    }));
  }
  return encoderStatusPromise;
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/gpu', async (_req, res) => {
  res.json({ encoders: await getHardwareEncoderStatus() });
});
app.get('/api/render/progress', (_req, res) => res.json(renderProgress));
app.post('/api/render', audioUpload.array('audioFiles', 16), async (req, res) => {
  const incomingFiles = req.files || [];
  const removeIncomingFiles = async () => Promise.all(incomingFiles.map((file) => fs.rm(file.path, { force: true }).catch(() => {})));
  let body = req.body;
  if (req.is('multipart/form-data')) {
    try { body = JSON.parse(req.body?.config || '{}'); }
    catch { await removeIncomingFiles(); return res.status(400).json({ error: 'Render settings must be valid JSON.' }); }
  }
  const validationError = validateRenderRequest(body);
  if (validationError) { await removeIncomingFiles(); return res.status(400).json({ error: validationError }); }
  if (incomingFiles.reduce((sum, file) => sum + file.size, 0) > 250 * 1024 * 1024) {
    await removeIncomingFiles();
    return res.status(413).json({ error: 'Uploaded audio tracks must be smaller than 250 MB total.' });
  }
  let audioTracks;
  try { audioTracks = await resolveAudioTracks(body.audioTracks, incomingFiles, body.duration ?? 3); }
  catch (error) { await removeIncomingFiles(); return res.status(400).json({ error: error.message }); }
  if (renderInProgress) { await removeIncomingFiles(); return res.status(429).json({ error: 'A render is already in progress. Try again in a moment.' }); }
  renderInProgress = true;
  const jobId = randomUUID();
  const framesDir = path.join(outputDir, `frames_${jobId}`);
  const videoName = `scene_${jobId}.mp4`;
  const outputVideo = path.join(outputDir, videoName);
  const { code, fps = 30, duration = 3 } = body;
  const dimensions = body.quality !== undefined || body.aspectRatio !== undefined
    ? resolveOutputDimensions(body.quality, body.aspectRatio)
    : { width: body.width ?? 1280, height: body.height ?? 720 };
  const { width, height } = dimensions;
  const totalFrames = Math.ceil(fps * duration);
  renderProgress = { status: 'preparing', stage: 'Checking GPU encoders', completed: 0, total: totalFrames, percent: 0 };
  const encoders = await getHardwareEncoderStatus();
  renderProgress = { ...renderProgress, status: 'rendering', stage: 'Rendering frames' };
  const silentVideo = audioTracks.length ? path.join(outputDir, `silent_${jobId}.mp4`) : outputVideo;
  try {
    let gpu = null;
    await renderFrames({
      serverUrl: `http://127.0.0.1:${activePort}`, code, fps, duration, width, height, framesDir,
      onGpuStatus: (status) => { gpu = status; renderProgress = { ...renderProgress, gpu: status }; },
      onProgress: ({ completed, total }) => {
        renderProgress = { ...renderProgress, status: 'rendering', stage: 'Rendering frames', completed, total, percent: Math.max(1, Math.floor(completed / total * 90)) };
      }
    });

    const preferredCodec = gpu?.nvidiaRecognized ? 'h264_nvenc' : gpu?.amdRecognized ? 'h264_amf' : null;
    const availableCodecs = encoders.filter((encoder) => encoder.available).map((encoder) => encoder.codec);
    const encoderCandidates = [
      ...[preferredCodec, ...hardwareEncoders.map((encoder) => encoder.codec)].filter((codec, index, all) => codec && all.indexOf(codec) === index && availableCodecs.includes(codec)),
      'libx264'
    ];
    const makeEncodeArgs = (encoder) => [
      '-y', '-progress', 'pipe:1', '-nostats', '-framerate', String(fps), '-i', path.join(framesDir, 'frame_%05d.png'),
      '-c:v', encoder,
      ...(encoder === 'h264_amf' ? ['-quality', 'quality'] : encoder === 'h264_nvenc' ? ['-preset', 'p5', '-cq', '17'] : ['-preset', 'medium', '-crf', '17']),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', String(duration), silentVideo
    ];
    let encoder = null;
    for (const candidate of encoderCandidates) {
      renderProgress = { ...renderProgress, status: 'encoding', stage: candidate === 'libx264' ? 'Using CPU encoder fallback' : `Trying ${encoderLabel(candidate)}`, completed: totalFrames, total: totalFrames, percent: 92 };
      try {
        await encodeWithProgress(makeEncodeArgs(candidate), duration, candidate, ({ stage, percent }) => {
          renderProgress = { ...renderProgress, status: 'encoding', stage, percent };
        });
        encoder = candidate;
        break;
      } catch (error) {
        await fs.rm(silentVideo, { force: true });
        if (candidate === 'libx264') throw error;
        renderProgress = { ...renderProgress, status: 'encoding', stage: `${encoderLabel(candidate)} unavailable; trying next encoder`, completed: totalFrames, total: totalFrames, percent: 94 };
      }
    }
    if (!encoder) throw new Error('No video encoder could complete the export.');
    if (audioTracks.length) {
      renderProgress = { ...renderProgress, status: 'encoding', stage: 'Mixing voiceover and sound effects', completed: totalFrames, total: totalFrames, percent: 95 };
      await mixAudioIntoVideo({
        inputVideo: silentVideo, outputVideo, duration, tracks: audioTracks,
        onProgress: (percent) => { renderProgress = { ...renderProgress, stage: 'Mixing voiceover and sound effects', percent }; }
      });
      await fs.rm(silentVideo, { force: true });
    }
    renderProgress = { ...renderProgress, status: 'encoding', stage: `Finishing ${encoderLabel(encoder)} export`, completed: totalFrames, total: totalFrames, percent: 99 };
    renderProgress = { ...renderProgress, status: 'complete', stage: encoder === 'libx264' ? 'Complete · CPU encoder used' : `Complete · ${encoderLabel(encoder)} GPU encoder used`, completed: totalFrames, total: totalFrames, percent: 100, encoder };
    return res.json({ videoUrl: `/output/${videoName}`, frames: totalFrames, width, height, fps, encoder });
  } catch (error) {
    await fs.rm(outputVideo, { force: true }).catch(() => {});
    await fs.rm(silentVideo, { force: true }).catch(() => {});
    renderProgress = { ...renderProgress, status: 'error', stage: error.message || 'Render failed', completed: renderProgress.completed, total: totalFrames, percent: renderProgress.percent };
    const message = error.code === 'ENOENT'
      ? 'FFmpeg was not found. Reinstall the project dependencies or set FFMPEG_PATH to a compatible FFmpeg build.'
      : error.message || 'The render failed.';
    return res.status(500).json({ error: message });
  } finally {
    await fs.rm(framesDir, { recursive: true, force: true }).catch(() => {});
    await removeIncomingFiles();
    renderInProgress = false;
  }
});

app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'Request body must be valid JSON.' });
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FILE_COUNT' ? 413 : 400;
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? (error.field === 'audioFiles' ? 'An uploaded audio track is larger than the 100 MB per-file limit.' : 'An uploaded asset is larger than the 20 MB per-file limit.')
      : error.code === 'LIMIT_FILE_COUNT' && error.field === 'audioFiles' ? 'Add no more than 16 audio tracks.' : error.message;
    return res.status(status).json({ error: message });
  }
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error(error);
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

export function startServer(listenPort = port) {
  const server = app.listen(listenPort, '127.0.0.1', () => {
    const address = server.address();
    activePort = address.port;
    console.log(`Frameforge is ready at http://127.0.0.1:${address.port}`);
    if (listenPort !== 0 && process.env.FRAMEFORGE_VOICE_AUTOSTART !== '0') {
        const python = process.env.FRAMEFORGE_PYTHON || path.join(rootDir, '.runtime', 'voice-service-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
      const fallbackPython = process.env.FRAMEFORGE_PYTHON || 'python';
      const command = process.env.FRAMEFORGE_PYTHON || (fs.stat(python).then(() => python).catch(() => fallbackPython));
      void Promise.resolve(command).then(async (executable) => {
        if (!process.env.FRAMEFORGE_VOICE_PORT) {
          try {
            await reserveVoicePort(voiceServicePort);
          } catch (error) {
            if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
            const preferredPort = voiceServicePort;
            voiceServicePort = await reserveVoicePort(0);
            console.warn(`Voice Studio port ${preferredPort} is busy; using ${voiceServicePort}.`);
          }
        }
        console.log(`Starting local Voice Studio service on 127.0.0.1:${voiceServicePort}…`);
        voiceServiceProcess = spawn(executable, ['-m', 'uvicorn', 'app:app', '--app-dir', voiceServiceDir, '--host', '127.0.0.1', '--port', String(voiceServicePort)], {
          cwd: voiceServiceDir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
          env: { ...process.env,
            FRAMEFORGE_FFMPEG_PATH: process.env.FRAMEFORGE_FFMPEG_PATH || process.env.FFMPEG_PATH || ffmpegPath,
            FRAMEFORGE_FFPROBE_PATH: process.env.FRAMEFORGE_FFPROBE_PATH || process.env.FFPROBE_PATH || resolveFfprobePath(),
            HF_HOME: process.env.HF_HOME || path.join(rootDir, '.runtime', 'huggingface-cache'),
            HF_HUB_DISABLE_TELEMETRY: process.env.HF_HUB_DISABLE_TELEMETRY || '1'
          }
        });
        voiceServiceProcess.once('error', (error) => {
          console.error(`Voice Studio could not start: ${error.message}`);
          voiceServiceProcess = null;
        });
        voiceServiceProcess.once('exit', (code, signal) => {
          if (code && code !== 0) console.error(`Voice Studio stopped during startup (exit ${code}${signal ? `, ${signal}` : ''}).`);
          voiceServiceProcess = null;
        });
        voiceServiceProcess.stderr.on('data', (chunk) => {
          const message = String(chunk).trim();
          if (message) console.error(`[Voice Studio] ${message}`);
        });
      }).catch((error) => console.error(`Voice Studio could not start: ${error.message}`));
    }
  });
  server.once('listening', () => { void startHyperFramesPreviewServer().catch((error) => console.error('HyperFrames preview server failed to start:', error.message)); });
  server.once('close', () => {
    void closeHyperFramesService();
    voiceServiceProcess?.kill();
    voiceServiceProcess = null;
  });
  return server;
}

function reserveVoicePort(portToCheck) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(portToCheck, '127.0.0.1', () => {
      const selectedPort = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(selectedPort));
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
