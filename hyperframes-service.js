import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import express from 'express';
import { resolveHyperFramesFfmpegPath, resolveHyperFramesFfprobePath } from './media-tools.js';
import { getVideoDuration, mixAudioIntoVideo, resolveAudioTracks } from './audio-mixer.js';

const execFileAsync = promisify(execFile);
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.join(rootDir, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');
const playerRuntimePath = path.join(rootDir, 'node_modules', '@hyperframes', 'player', 'dist', 'hyperframe.runtime.iife.js');
const tempRoot = path.join(os.tmpdir(), 'frameforge-hyperframes');
const MAX_ASSETS = 16;
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const MAX_PROJECT_BYTES = 40 * 1024 * 1024;
const MAX_TEXT_BYTES = 1_000_000;
const JOB_TTL_MS = 60 * 60 * 1000;
let compressedPlayerRuntime;
const ASSET_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac',
  '.mp4', '.webm', '.mov', '.woff', '.woff2', '.ttf', '.otf', '.json', '.txt'
]);
const RESOLUTIONS = {
  landscape: [1920, 1080], portrait: [1080, 1920], square: [1080, 1080],
  'landscape-1440p': [2560, 1440], 'portrait-1440p': [1440, 2560], 'square-1440p': [1440, 1440],
  'landscape-4k': [3840, 2160], 'portrait-4k': [2160, 3840], 'square-4k': [2160, 2160]
};
const CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; worker-src 'self' blob:";

const jobs = new Map();
let activeOperation = null;
let previewServer;
let previewServerPromise;
let tempRootReady;

async function ensureTempRoot() {
  if (!tempRootReady) {
    tempRootReady = (async () => {
      await fs.mkdir(tempRoot, { recursive: true });
      await fs.mkdir(path.join(tempRoot, 'cli-cache'), { recursive: true });
      await fs.mkdir(path.join(tempRoot, 'font-cache'), { recursive: true });
      const entries = await fs.readdir(tempRoot, { withFileTypes: true });
      const staleBefore = Date.now() - JOB_TTL_MS;
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(entry.name)) continue;
        const target = path.join(tempRoot, entry.name);
        const stat = await fs.stat(target).catch(() => null);
        if (stat && stat.mtimeMs < staleBefore) await fs.rm(target, { recursive: true, force: true });
      }
    })();
  }
  return tempRootReady;
}

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 19)) throw httpError('The HyperFrames page requires Node.js 22.19 or newer. The Three.js page remains available on your current Node.js version.', 503);
}

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function rootInfo(html) {
  const tags = [...html.matchAll(/<([a-z][\w:-]*)\b[^>]*>/gi)];
  const roots = tags.filter((match) => /\bdata-composition-id\s*=/.test(match[0]));
  const tag = roots.find((match) => /\bid\s*=\s*["']root["']/i.test(match[0])) || roots[0];
  if (!tag) return null;
  const read = (name) => tag[0].match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] ?? null;
  const compositionId = read('data-composition-id');
  const start = Number(read('data-start'));
  const width = Number(read('data-width'));
  const height = Number(read('data-height'));
  const durationRaw = read('data-duration');
  const duration = durationRaw === null ? null : Number(durationRaw);
  const fpsRaw = read('data-fps');
  return { compositionId, start, width, height, duration, fps: fpsRaw === null ? 30 : Number(fpsRaw) };
}

export function validateCompositionContract(html) {
  if (typeof html !== 'string' || html.trim().length === 0) return { errors: ['Add an index.html composition first.'], composition: null };
  if (Buffer.byteLength(html, 'utf8') > MAX_TEXT_BYTES) return { errors: ['index.html must be smaller than 1 MB.'], composition: null };
  const composition = rootInfo(html);
  if (!composition) return { errors: ['The composition must include an element with data-composition-id.'], composition: null };
  const errors = [];
  if (!composition.compositionId?.trim()) errors.push('The composition root needs a non-empty data-composition-id.');
  if (!Number.isFinite(composition.start) || composition.start !== 0) errors.push('The composition root must have data-start="0".');
  if (!Number.isInteger(composition.width) || composition.width < 2 || composition.width > 16384) errors.push('The composition root needs a positive integer data-width (up to 16384).');
  if (!Number.isInteger(composition.height) || composition.height < 2 || composition.height > 16384) errors.push('The composition root needs a positive integer data-height (up to 16384).');
  if (composition.duration !== null && (!Number.isFinite(composition.duration) || composition.duration <= 0 || composition.duration > 3600)) errors.push('data-duration must be a finite number greater than 0 and no more than 3600 seconds.');
  if (!Number.isFinite(composition.fps) || composition.fps < 1 || composition.fps > 240) errors.push('data-fps must be between 1 and 240 when provided.');
  return { errors, composition };
}

function safeDiagnostic(text, projectDir) {
  let value = String(text || '');
  if (projectDir) value = value.split(projectDir).join('<project>');
  value = value.replace(/[A-Za-z]:\\[^\r\n\s"']+/g, '<local-path>');
  value = value.replace(/\/(?:tmp|var\/tmp|private\/var|Users|home)\/[^\r\n\s"']+/g, '<local-path>');
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(-6000);
}

function sanitizeReport(value, projectDir, depth = 0) {
  if (depth > 12) return '[report depth omitted]';
  if (typeof value === 'string') return safeDiagnostic(value, projectDir);
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => sanitizeReport(item, projectDir, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 200).map(([key, item]) => [key, sanitizeReport(item, projectDir, depth + 1)]));
  }
  return value;
}

function pushLog(job, text, projectDir) {
  const clean = safeDiagnostic(text, projectDir).trim();
  if (!clean) return;
  for (const line of clean.split(/\r?\n/)) {
    if (!line.trim()) continue;
    job.logs.push(line.slice(0, 500));
    if (job.logs.length > 80) job.logs.shift();
    const fraction = line.match(/(?:frames?|progress|capture)[^\d]{0,24}(\d+)\s*(?:\/|of)\s*(\d+)/i);
    const percent = line.match(/(?:progress|render|capture)?\s*(\d{1,3}(?:\.\d+)?)%/i);
    if (fraction && Number(fraction[2]) > 0) job.progress = Math.min(99, Math.max(job.progress || 0, Math.floor(Number(fraction[1]) / Number(fraction[2]) * 100)));
    else if (percent) job.progress = Math.min(99, Math.max(job.progress || 0, Math.floor(Number(percent[1]))));
    if (job.status === 'rendering' && line.trim().length < 180) job.stage = line.trim();
  }
}

function runCli(args, cwd, job, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliEntry, ...args], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_USE_SYSTEM_CA: process.env.NODE_USE_SYSTEM_CA || '1',
        HYPERFRAMES_CACHE_DIR: path.join(tempRoot, 'cli-cache'),
        HYPERFRAMES_FONT_CACHE_DIR: path.join(tempRoot, 'font-cache'),
        HYPERFRAMES_FFMPEG_PATH: resolveHyperFramesFfmpegPath(),
        HYPERFRAMES_FFPROBE_PATH: resolveHyperFramesFfprobePath()
      }
    });
    let stdout = '';
    let stderr = '';
    let outPending = '';
    let errPending = '';
    let timedOut = false;
    let settled = false;
    let killTimer;
    const append = (current, chunk) => (current + chunk).slice(-200_000);
    const consume = (stream, chunk, isError) => {
      if (isError) stderr = append(stderr, chunk);
      else stdout = append(stdout, chunk);
      const pending = isError ? errPending + chunk : outPending + chunk;
      const lines = pending.split(/[\r\n]/);
      const remainder = lines.pop() || '';
      if (isError) errPending = remainder;
      else outPending = remainder;
      for (const line of lines) pushLog(job, line, cwd);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => consume('stdout', chunk, false));
    child.stderr.on('data', (chunk) => consume('stderr', chunk, true));
    const timeout = setTimeout(() => {
      timedOut = true;
      job.stage = 'Stopping HyperFrames after the time limit';
      child.kill('SIGTERM');
      if (process.platform === 'win32' && child.pid) {
        execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
      }
      killTimer = setTimeout(() => { if (!settled) child.kill('SIGKILL'); }, 4000);
      killTimer.unref?.();
    }, timeoutMs);
    timeout.unref?.();
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(killTimer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(killTimer);
      if (outPending) pushLog(job, outPending, cwd);
      if (errPending) pushLog(job, errPending, cwd);
      resolve({ code, signal, timedOut, stdout, stderr });
    });
  });
}

function parseJsonOutput(output) {
  const lines = String(output || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{') || !lines[i].endsWith('}')) continue;
    try { return JSON.parse(lines[i]); } catch { /* Try a larger JSON envelope below. */ }
  }
  const first = String(output || '').indexOf('{');
  const last = String(output || '').lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(String(output).slice(first, last + 1)); } catch { /* Keep raw diagnostics. */ }
  }
  return null;
}

function publicJob(job) {
  return {
    jobId: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    errors: sanitizeReport(job.validation?.errors || [], job.projectDir),
    warnings: sanitizeReport(job.validation?.warnings || [], job.projectDir),
    report: sanitizeReport(job.validation?.report || null, job.projectDir),
    composition: job.composition || null,
    logs: job.logs.slice(-30),
    error: job.error || null,
    previewUrl: job.previewReady ? `http://127.0.0.1:${previewServer?.address()?.port}/${job.id}/index.html` : null,
    previewRuntime: 'bundled-v1',
    downloadUrl: job.status === 'completed' ? `/api/hyperframes/downloads/${job.id}` : null
  };
}

function normalizeProjectHtml(html, stylesCss, scriptJs) {
  const head = html.match(/<head\b[^>]*>/i);
  if (!head) throw httpError('index.html must contain a <head> element.');
  let result = html;
  const linkPattern = /<link\b[^>]*\bhref\s*=\s*["'](?:\.\/)?styles\.css["'][^>]*>/i;
  if (stylesCss && !linkPattern.test(result)) {
    result = result.replace(head[0], `${head[0]}\n<meta http-equiv="Content-Security-Policy" content="${CSP}">\n<link rel="stylesheet" href="styles.css">`);
  } else {
    result = result.replace(head[0], `${head[0]}\n<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  }
  const scriptPattern = /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/)?script\.js["'][^>]*>/i;
  if (scriptJs && !scriptPattern.test(result)) {
    if (/<\/body\s*>/i.test(result)) result = result.replace(/<\/body\s*>/i, '<script defer src="script.js"></script>\n</body>');
    else result += '\n<script defer src="script.js"></script>\n';
  }
  return result;
}

export function injectPreviewRuntime(html) {
  if (/hyperframe\.runtime\.iife\.js/i.test(html)) return html;
  const runtimeTag = '<script src="/__frameforge/hyperframe.runtime.iife.js"></script>';
  if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, `${runtimeTag}\n</head>`);
  return html.replace(/<body\b[^>]*>/i, (bodyTag) => `${runtimeTag}\n${bodyTag}`);
}

function cleanUploadedName(originalName) {
  const supplied = String(originalName || '').replace(/\\/g, '/');
  const basename = supplied.split('/').at(-1) || '';
  if (!basename || basename === '.' || basename === '..' || supplied.includes('/')) throw httpError('Asset filenames cannot contain folder paths. Upload individual files.');
  const safe = basename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
  const extension = path.extname(safe).toLowerCase();
  if (!safe || safe.startsWith('.') || !ASSET_EXTENSIONS.has(extension)) throw httpError(`Unsupported asset file type: ${extension || 'unknown'}.`);
  return safe;
}

async function writeProject(fields, files) {
  const html = fields.indexHtml;
  const stylesCss = fields.stylesCss || '';
  const scriptJs = fields.scriptJs || '';
  for (const [name, value] of [['index.html', html], ['styles.css', stylesCss], ['script.js', scriptJs]]) {
    if (typeof value !== 'string') throw httpError(`${name} content is required as a text field.`);
    if (Buffer.byteLength(value, 'utf8') > MAX_TEXT_BYTES) throw httpError(`${name} must be smaller than 1 MB.`);
  }
  if (files.length > MAX_ASSETS) throw httpError(`Upload no more than ${MAX_ASSETS} assets.`);
  const total = Buffer.byteLength(html) + Buffer.byteLength(stylesCss) + Buffer.byteLength(scriptJs) + files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_PROJECT_BYTES) throw httpError('The complete project must be smaller than 40 MB.');
  const uniqueNames = new Set();
  const safeAssets = files.map((file) => {
    if (file.size > MAX_ASSET_BYTES) throw httpError('Each uploaded asset must be smaller than 20 MB.');
    const name = cleanUploadedName(file.originalname);
    const key = name.toLowerCase();
    if (uniqueNames.has(key)) throw httpError(`Asset filename is duplicated: ${name}.`);
    uniqueNames.add(key);
    return { name, buffer: file.buffer };
  });
  const contract = validateCompositionContract(html);
  const projectHtml = normalizeProjectHtml(html, stylesCss, scriptJs);
  const id = randomUUID();
  const projectDir = path.join(tempRoot, id);
  await ensureTempRoot();
  await fs.mkdir(projectDir, { recursive: true });
  try {
    await fs.writeFile(path.join(projectDir, 'index.html'), projectHtml, 'utf8');
    if (stylesCss) await fs.writeFile(path.join(projectDir, 'styles.css'), stylesCss, 'utf8');
    if (scriptJs) await fs.writeFile(path.join(projectDir, 'script.js'), scriptJs, 'utf8');
    if (safeAssets.length) {
      const assetDir = path.join(projectDir, 'assets');
      await fs.mkdir(assetDir);
      for (const asset of safeAssets) await fs.writeFile(path.join(assetDir, asset.name), asset.buffer, { flag: 'wx' });
    }
  } catch (error) {
    await fs.rm(projectDir, { recursive: true, force: true });
    throw error;
  }
  const job = {
    id, projectDir, createdAt: Date.now(), status: 'validating', stage: 'Running HyperFrames check', progress: null,
    logs: [], error: null, validation: null, composition: contract.composition, previewReady: false,
    outputPath: null, downloadName: null
  };
  jobs.set(id, job);
  return { job, contract };
}

export async function validateHyperFramesProject(fields, files = []) {
  checkNodeVersion();
  if (activeOperation) throw httpError('A HyperFrames validation or render is already running. Try again when it finishes.', 429);
  activeOperation = 'validation';
  let job;
  try {
    const written = await writeProject(fields, files);
    job = written.job;
    if (written.contract.errors.length) {
      job.validation = { errors: written.contract.errors, warnings: [], report: null };
      job.status = 'invalid';
      job.stage = 'Composition attributes need attention';
      return publicJob(job);
    }
    await startHyperFramesPreviewServer();
    const result = await runCli(['check', '--json', '--samples=3', '--no-craft', '--no-contrast'], job.projectDir, job, 5 * 60 * 1000);
    const report = parseJsonOutput(result.stdout) || parseJsonOutput(result.stderr);
    const ok = !result.timedOut && result.code === 0 && report?.ok !== false;
    const errors = Array.isArray(report?.errors) ? report.errors : [];
    const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
    if (!ok && !errors.length) errors.push(result.timedOut ? 'HyperFrames validation timed out after 5 minutes.' : safeDiagnostic(result.stderr || result.stdout || `HyperFrames check exited with code ${result.code}.`, job.projectDir));
    job.validation = { errors, warnings, report };
    job.status = ok ? 'validated' : 'invalid';
    job.stage = ok ? 'Composition validated and ready to preview' : 'Validation found issues';
    job.previewReady = ok;
    job.progress = ok ? 100 : null;
    return publicJob(job);
  } catch (error) {
    if (job) {
      job.status = 'invalid';
      job.stage = 'Validation could not finish';
      job.validation = { errors: [safeDiagnostic(error.message, job.projectDir)], warnings: [], report: null };
      return publicJob(job);
    }
    throw error;
  } finally {
    activeOperation = null;
  }
}

function validateResolutionOverride(preset, composition) {
  if (!preset) return null;
  const target = RESOLUTIONS[preset];
  if (!target) throw httpError('Choose a supported HyperFrames resolution preset.');
  const { width, height } = composition || {};
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw httpError('The composition must declare a valid width and height before using a resolution override.');
  if (target[0] * height !== target[1] * width) throw httpError('The selected resolution preset must use the same aspect ratio as the composition.');
  const scaleX = target[0] / width;
  const scaleY = target[1] / height;
  if (scaleX !== scaleY || scaleX < 1 || !Number.isInteger(scaleX)) throw httpError('The selected resolution must be an integer upscale of the composition size.');
  return preset;
}

async function renderJob(job, options) {
  let outputPath;
  let mixedPath;
  try {
    const renderDir = path.join(job.projectDir, 'renders');
    await fs.mkdir(renderDir, { recursive: true });
    outputPath = path.join(renderDir, `render-${job.id}.mp4`);
    job.outputPath = outputPath;
    job.status = 'rendering';
    job.stage = 'HyperFrames is rendering your composition';
    job.progress = null;
    const args = ['render', '--format', 'mp4', '--quality', options.quality, '--workers', '1', '--output', outputPath];
    if (options.resolution) args.push('--resolution', options.resolution);
    const result = await runCli(args, job.projectDir, job, 30 * 60 * 1000);
    if (result.timedOut) throw new Error('HyperFrames rendering timed out after 30 minutes.');
    if (result.code !== 0) throw new Error(result.stderr || result.stdout || `HyperFrames render exited with code ${result.code}.`);
    const stat = await fs.stat(outputPath).catch(() => null);
    if (!stat?.isFile() || stat.size === 0) throw new Error('HyperFrames finished without producing an MP4 file.');
    if (options.audioTracks.length) {
      const duration = Number(job.composition?.duration) || await getVideoDuration(outputPath);
      mixedPath = path.join(renderDir, `render-${job.id}-mixed.mp4`);
      job.status = 'rendering';
      job.stage = 'Mixing voiceover and sound effects';
      job.progress = 95;
      await mixAudioIntoVideo({
        inputVideo: outputPath, outputVideo: mixedPath, duration, tracks: options.audioTracks,
        onProgress: (percent) => { job.stage = 'Mixing voiceover and sound effects'; job.progress = percent; }
      });
      await fs.copyFile(mixedPath, outputPath);
      await fs.rm(mixedPath, { force: true });
      mixedPath = null;
    }
    job.status = 'completed';
    job.stage = 'MP4 render complete';
    job.progress = 100;
    job.downloadName = options.filename;
  } catch (error) {
    job.status = 'failed';
    job.stage = 'HyperFrames render failed';
    job.error = safeDiagnostic(error.message, job.projectDir);
    if (outputPath) await fs.rm(outputPath, { force: true }).catch(() => {});
    if (mixedPath) await fs.rm(mixedPath, { force: true }).catch(() => {});
  } finally {
    if (job.audioOverlayDir) await fs.rm(job.audioOverlayDir, { recursive: true, force: true }).catch(() => {});
    activeOperation = null;
  }
}

export async function startHyperFramesRender({ jobId, filename, quality, resolution, audioTracks: rawAudioTracks = [], audioFiles = [] }) {
  checkNodeVersion();
  const job = jobs.get(jobId);
  if (!job || job.status !== 'validated') throw httpError('Validate this composition successfully before rendering.');
  if (activeOperation) throw httpError('A HyperFrames validation or render is already running. Try again when it finishes.', 429);
  if (!['draft', 'looks', 'delivery'].includes(quality)) throw httpError('Choose draft, looks, or delivery render quality.');
  const safeResolution = validateResolutionOverride(resolution, job.composition);
  const cleanName = sanitizeOutputFilename(filename);
  activeOperation = 'render';
  job.status = 'queued';
  job.stage = 'Preparing HyperFrames render';
  try {
    const audioTracks = await resolveAudioTracks(rawAudioTracks, audioFiles, job.composition?.duration);
    const incomingPaths = new Set(audioFiles.map((file) => file.path));
    if (audioTracks.some((track) => incomingPaths.has(track.sourcePath))) {
      job.audioOverlayDir = path.join(job.projectDir, 'audio-overlay');
      await fs.mkdir(job.audioOverlayDir, { recursive: true });
      const copies = new Map();
      for (const track of audioTracks) {
        if (!incomingPaths.has(track.sourcePath)) continue;
        let copyPath = copies.get(track.sourcePath);
        if (!copyPath) {
          copyPath = path.join(job.audioOverlayDir, `${randomUUID()}${path.extname(track.sourcePath).toLowerCase()}`);
          await fs.copyFile(track.sourcePath, copyPath);
          copies.set(track.sourcePath, copyPath);
        }
        track.sourcePath = copyPath;
      }
    }
    void renderJob(job, { filename: cleanName, quality, resolution: safeResolution, audioTracks });
  } catch (error) {
    if (job.audioOverlayDir) await fs.rm(job.audioOverlayDir, { recursive: true, force: true }).catch(() => {});
    job.audioOverlayDir = null;
    job.status = 'validated';
    job.stage = 'Ready to render';
    activeOperation = null;
    throw error;
  }
  return publicJob(job);
}

export function sanitizeOutputFilename(value) {
  const original = String(value || '').trim();
  const base = original.replace(/\\/g, '/').split('/').at(-1) || '';
  const withoutExt = base.replace(/\.mp4$/i, '');
  const clean = withoutExt.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/\.{2,}/g, '.').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 100);
  if (!clean) throw httpError('Enter a filename using letters, numbers, spaces, dots, underscores, or hyphens.');
  return `${clean}.mp4`;
}

export function getHyperFramesJob(jobId) {
  const job = jobs.get(jobId);
  return job ? publicJob(job) : null;
}

export function getHyperFramesDownload(jobId) {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'completed' || !job.outputPath || !job.downloadName) return null;
  return { path: job.outputPath, filename: job.downloadName };
}

export function startHyperFramesPreviewServer() {
  if (previewServer?.listening) return Promise.resolve(previewServer);
  if (previewServerPromise) return previewServerPromise;
  const previewApp = express();
  previewApp.use(async (req, res) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path === '/__frameforge/hyperframe.runtime.iife.js') {
      try {
        if (!compressedPlayerRuntime) compressedPlayerRuntime = gzipSync(await fs.readFile(playerRuntimePath));
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Vary', 'Accept-Encoding');
        return res.end(compressedPlayerRuntime);
      } catch {
        return res.status(500).send('HyperFrames preview runtime could not be loaded.');
      }
    }
    const parts = req.path.split('/').filter(Boolean).map((part) => {
      try { return decodeURIComponent(part); } catch { return ''; }
    });
    const [jobId, ...fileParts] = parts;
    const job = jobs.get(jobId);
    if (!job?.previewReady || !fileParts.length) return res.status(404).send('Preview is not available.');
    const projectRoot = path.resolve(job.projectDir);
    const filePath = path.resolve(projectRoot, ...fileParts);
    if (!filePath.startsWith(`${projectRoot}${path.sep}`)) return res.status(404).send('Preview file not found.');
    if (fileParts.length === 1 && fileParts[0] === 'index.html') {
      try {
        const source = await fs.readFile(filePath, 'utf8');
        return res.type('html').send(injectPreviewRuntime(source));
      } catch (error) {
        return res.status(error.code === 'ENOENT' ? 404 : 500).send('Preview composition could not be loaded.');
      }
    }
    res.sendFile(filePath, { dotfiles: 'deny' }, (error) => {
      if (error && !res.headersSent) res.status(error.code === 'ENOENT' ? 404 : 500).send('Preview file could not be served.');
    });
  });
  previewServerPromise = new Promise((resolve, reject) => {
    previewServer = previewApp.listen(0, '127.0.0.1', () => resolve(previewServer));
    previewServer.once('error', reject);
  }).finally(() => { previewServerPromise = null; });
  return previewServerPromise;
}

export async function closeHyperFramesService() {
  if (previewServer?.listening) await new Promise((resolve) => previewServer.close(resolve));
  previewServer = null;
  for (const job of jobs.values()) {
    await fs.rm(job.projectDir, { recursive: true, force: true }).catch(() => {});
  }
  jobs.clear();
  activeOperation = null;
}

const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs) {
    if (job.createdAt >= cutoff || job.status === 'rendering' || job.status === 'queued') continue;
    jobs.delete(id);
    void fs.rm(job.projectDir, { recursive: true, force: true });
  }
}, 5 * 60 * 1000);
cleanupTimer.unref?.();
