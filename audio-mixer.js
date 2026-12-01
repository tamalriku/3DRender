import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { getSfxLibraryPath } from './audio-library.js';
import { resolveAppFfmpegPath, resolveFfprobePath } from './media-tools.js';

const execFileAsync = promisify(execFile);
const MAX_TRACKS = 16;
const MAX_VIDEO_DURATION = 3600;

function invalidAudioRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function parseTrackList(value) {
  if (value === undefined || value === null || value === '') return [];
  let tracks;
  try { tracks = typeof value === 'string' ? JSON.parse(value) : value; }
  catch { throw invalidAudioRequest('Audio track settings must be valid JSON.'); }
  if (!Array.isArray(tracks) || tracks.length > MAX_TRACKS) throw invalidAudioRequest(`Add no more than ${MAX_TRACKS} audio tracks.`);
  return tracks;
}

function boundedNumber(value, label, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw invalidAudioRequest(`${label} must be between ${min} and ${max}.`);
  return number;
}

export async function resolveAudioTracks(rawTracks, uploadedFiles = [], videoDuration = null) {
  const descriptors = parseTrackList(rawTracks);
  const tracks = [];
  for (const [index, item] of descriptors.entries()) {
    if (!item || !['voiceover', 'sfx'].includes(item.kind)) throw invalidAudioRequest(`Audio track ${index + 1} needs a voiceover or SFX type.`);
    const start = boundedNumber(item.start, `Track ${index + 1} start time`, 0, MAX_VIDEO_DURATION);
    if (Number.isFinite(videoDuration) && start >= videoDuration) throw invalidAudioRequest(`Track ${index + 1} must start before the video ends.`);
    const trimStart = boundedNumber(item.trimStart, `Track ${index + 1} trim start`, 0, MAX_VIDEO_DURATION);
    const trimEnd = boundedNumber(item.trimEnd, `Track ${index + 1} trim end`, 0.001, MAX_VIDEO_DURATION);
    if (trimEnd <= trimStart) throw invalidAudioRequest(`Track ${index + 1} trim end must be after its trim start.`);
    const clipDuration = trimEnd - trimStart;
    const gain = boundedNumber(item.gain, `Track ${index + 1} volume`, 0, 2);
    const fadeIn = boundedNumber(item.fadeIn ?? 0, `Track ${index + 1} fade-in`, 0, clipDuration);
    const fadeOut = boundedNumber(item.fadeOut ?? 0, `Track ${index + 1} fade-out`, 0, clipDuration);
    let sourcePath;
    if (typeof item.libraryId === 'string' && item.fileIndex === undefined) {
      sourcePath = await getSfxLibraryPath(item.libraryId);
      if (!sourcePath) throw invalidAudioRequest(`SFX library item “${String(item.name || 'sound').slice(0, 100)}” is no longer available. Refresh the library and add it again.`);
    } else if (Number.isInteger(item.fileIndex) && item.fileIndex >= 0 && item.fileIndex < uploadedFiles.length && !item.libraryId) {
      sourcePath = uploadedFiles[item.fileIndex]?.path;
      if (!sourcePath) throw invalidAudioRequest(`Uploaded audio for track ${index + 1} was not received.`);
    } else {
      throw invalidAudioRequest(`Audio track ${index + 1} must reference an uploaded file or an SFX library item.`);
    }
    tracks.push({
      kind: item.kind,
      name: String(item.name || `Audio track ${index + 1}`).slice(0, 160),
      sourcePath,
      start,
      trimStart,
      trimEnd,
      gain,
      fadeIn,
      fadeOut
    });
  }
  return tracks;
}

export async function getVideoDuration(videoPath, ffprobePath = resolveFfprobePath()) {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath
  ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 });
  const duration = Number(stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_VIDEO_DURATION) throw new Error('Could not determine the rendered video duration for its audio mix.');
  return duration;
}

async function videoHasAudio(videoPath, ffprobePath) {
  try {
    const { stdout } = await execFileAsync(ffprobePath, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', videoPath
    ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 });
    return stdout.trim().length > 0;
  } catch { return false; }
}

function seconds(value) { return Number(value).toFixed(3); }

export async function mixAudioIntoVideo({ inputVideo, outputVideo, duration, tracks, ffmpegPath = resolveAppFfmpegPath(), ffprobePath = resolveFfprobePath(), onProgress = () => {} }) {
  if (!tracks.length) return false;
  const hasBaseAudio = await videoHasAudio(inputVideo, ffprobePath);
  const args = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats', '-i', inputVideo];
  for (const track of tracks) args.push('-i', track.sourcePath);

  const filters = [];
  const labels = [];
  if (hasBaseAudio) {
    filters.push(`[0:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration=${seconds(duration)},asetpts=PTS-STARTPTS[a_base]`);
    labels.push('[a_base]');
  }
  tracks.forEach((track, index) => {
    const inputIndex = index + 1;
    const label = `[a_track_${index}]`;
    const clipDuration = track.trimEnd - track.trimStart;
    const chain = [
      `atrim=start=${seconds(track.trimStart)}:end=${seconds(track.trimEnd)}`,
      'asetpts=PTS-STARTPTS',
      `volume=${seconds(track.gain)}`,
      'aresample=48000',
      'aformat=sample_rates=48000:channel_layouts=stereo'
    ];
    if (track.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${seconds(track.fadeIn)}`);
    if (track.fadeOut > 0) chain.push(`afade=t=out:st=${seconds(Math.max(0, clipDuration - track.fadeOut))}:d=${seconds(track.fadeOut)}`);
    chain.push(`adelay=${Math.round(track.start * 1000)}:all=1`);
    filters.push(`[${inputIndex}:a:0]${chain.join(',')}${label}`);
    labels.push(label);
  });
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.96,atrim=duration=${seconds(duration)}[a_mix]`);
  args.push(
    '-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', '[a_mix]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', seconds(duration), '-movflags', '+faststart', outputVideo
  );

  await fs.rm(outputVideo, { force: true });
  const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let pending = '';
  const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
  const result = await new Promise((resolve, reject) => {
    let settled = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('out_time_us=')) continue;
        const encodedSeconds = Number(line.slice('out_time_us='.length)) / 1_000_000;
        if (Number.isFinite(encodedSeconds)) onProgress(Math.min(99, Math.max(95, Math.floor(95 + encodedSeconds / duration * 4))));
      }
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-16000); });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `FFmpeg audio mix exited with ${code ?? signal}.`));
    });
  }).finally(() => clearTimeout(timer));
  void result;
  return true;
}
