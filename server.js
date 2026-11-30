import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { renderFrames } from './render.js';
import { resolveOutputDimensions } from './public/render-settings.js';

const execFileAsync = promisify(execFile);
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const outputDir = path.join(rootDir, 'output');
const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
export const app = express();
const port = Number(process.env.PORT || 3000);
let activePort = port;
let renderInProgress = false;
let renderProgress = { status: 'idle', stage: 'Ready to render', completed: 0, total: 0, percent: 0 };
let encoderStatusPromise;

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
          onProgress({ stage: `Encoding with ${encoder === 'h264_amf' ? 'AMD AMF' : 'CPU'}`, percent });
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
app.use((req, res, next) => {
  if (req.path.startsWith('/node_modules/three/')) res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use('/node_modules', express.static(path.join(rootDir, 'node_modules')));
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

function getAmfEncoderStatus() {
  if (!encoderStatusPromise) {
    encoderStatusPromise = execFileAsync(ffmpegPath, [
      '-hide_banner', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=1',
      '-frames:v', '1', '-c:v', 'h264_amf', '-f', 'null', '-'
    ], { timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024 })
      .then(() => ({ available: true, codec: 'h264_amf', label: 'AMD AMF H.264' }))
      .catch((error) => ({ available: false, codec: null, label: 'CPU encoder fallback', reason: error.message }));
  }
  return encoderStatusPromise;
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/gpu', async (_req, res) => {
  res.json({ encoder: await getAmfEncoderStatus() });
});
app.get('/api/render/progress', (_req, res) => res.json(renderProgress));
app.post('/api/render', async (req, res) => {
  const validationError = validateRenderRequest(req.body);
  if (validationError) return res.status(400).json({ error: validationError });
  if (renderInProgress) return res.status(429).json({ error: 'A render is already in progress. Try again in a moment.' });
  renderInProgress = true;
  const jobId = randomUUID();
  const framesDir = path.join(outputDir, `frames_${jobId}`);
  const videoName = `scene_${jobId}.mp4`;
  const outputVideo = path.join(outputDir, videoName);
  const { code, fps = 30, duration = 3 } = req.body;
  const dimensions = req.body.quality !== undefined || req.body.aspectRatio !== undefined
    ? resolveOutputDimensions(req.body.quality, req.body.aspectRatio)
    : { width: req.body.width ?? 1280, height: req.body.height ?? 720 };
  const { width, height } = dimensions;
  const totalFrames = Math.ceil(fps * duration);
  renderProgress = { status: 'preparing', stage: 'Checking AMD encoder', completed: 0, total: totalFrames, percent: 0 };
  const amf = await getAmfEncoderStatus();
  renderProgress = { ...renderProgress, status: 'rendering', stage: 'Rendering frames' };
  try {
    await renderFrames({
      serverUrl: `http://127.0.0.1:${activePort}`, code, fps, duration, width, height, framesDir,
      onGpuStatus: (gpu) => { renderProgress = { ...renderProgress, gpu }; },
      onProgress: ({ completed, total }) => {
        renderProgress = { ...renderProgress, status: 'rendering', stage: 'Rendering frames', completed, total, percent: Math.max(1, Math.floor(completed / total * 90)) };
      }
    });

    renderProgress = { ...renderProgress, status: 'encoding', stage: amf.available ? 'Encoding with AMD AMF' : 'Encoding with CPU fallback', completed: totalFrames, total: totalFrames, percent: 92 };
    const makeEncodeArgs = (encoder) => [
      '-y', '-progress', 'pipe:1', '-nostats', '-framerate', String(fps), '-i', path.join(framesDir, 'frame_%05d.png'),
      '-c:v', encoder,
      ...(encoder === 'h264_amf' ? ['-quality', 'quality'] : ['-preset', 'medium', '-crf', '17']),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', String(duration), outputVideo
    ];
    let encoder = amf.available ? 'h264_amf' : 'libx264';
    try {
      await encodeWithProgress(makeEncodeArgs(encoder), duration, encoder, ({ stage, percent }) => {
        renderProgress = { ...renderProgress, status: 'encoding', stage, percent };
      });
    } catch (error) {
      if (encoder !== 'h264_amf') throw error;
      await fs.rm(outputVideo, { force: true });
      encoder = 'libx264';
      renderProgress = { ...renderProgress, status: 'encoding', stage: 'AMD encoder unavailable; switching to CPU', completed: totalFrames, total: totalFrames, percent: 94 };
      await encodeWithProgress(makeEncodeArgs(encoder), duration, encoder, ({ stage, percent }) => {
        renderProgress = { ...renderProgress, status: 'encoding', stage, percent };
      });
    }
    renderProgress = { ...renderProgress, status: 'complete', stage: encoder === 'h264_amf' ? 'Complete · AMD GPU encoder used' : 'Complete · CPU encoder used', completed: totalFrames, total: totalFrames, percent: 100, encoder };
    return res.json({ videoUrl: `/output/${videoName}`, frames: totalFrames, width, height, fps, encoder });
  } catch (error) {
    await fs.rm(outputVideo, { force: true }).catch(() => {});
    renderProgress = { ...renderProgress, status: 'error', stage: error.message || 'Render failed', completed: renderProgress.completed, total: totalFrames, percent: renderProgress.percent };
    const message = error.code === 'ENOENT'
      ? 'FFmpeg was not found. Install FFmpeg and add it to PATH, or set FFMPEG_PATH.'
      : error.message || 'The render failed.';
    return res.status(500).json({ error: message });
  } finally {
    await fs.rm(framesDir, { recursive: true, force: true }).catch(() => {});
    renderInProgress = false;
  }
});

app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'Request body must be valid JSON.' });
  console.error(error);
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

export function startServer(listenPort = port) {
  const server = app.listen(listenPort, '127.0.0.1', () => {
    const address = server.address();
    activePort = address.port;
    console.log(`Frameforge is ready at http://127.0.0.1:${address.port}`);
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
