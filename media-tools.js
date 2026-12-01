import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from '@derhuerst/ffprobe-static';

const commandAvailable = new Map();

function canRun(command) {
  if (!command) return false;
  if (commandAvailable.has(command)) return commandAvailable.get(command);
  const result = spawnSync(command, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  const available = !result.error && result.status === 0;
  commandAvailable.set(command, available);
  return available;
}

function resolveTool({ override, systemCommand, packagedPath }) {
  if (override) return override;
  // Prefer a system build when present so custom hardware encoders are retained.
  if (canRun(systemCommand)) return systemCommand;
  if (packagedPath && existsSync(packagedPath)) return packagedPath;
  return systemCommand;
}

export function resolveAppFfmpegPath() {
  return resolveTool({ override: process.env.FFMPEG_PATH, systemCommand: 'ffmpeg', packagedPath: ffmpegStatic });
}

export function resolveFfprobePath() {
  return resolveTool({ override: process.env.FFPROBE_PATH, systemCommand: 'ffprobe', packagedPath: ffprobeStatic });
}

export function resolveHyperFramesFfmpegPath() {
  return resolveTool({
    override: process.env.HYPERFRAMES_FFMPEG_PATH || process.env.FFMPEG_PATH,
    systemCommand: 'ffmpeg',
    packagedPath: ffmpegStatic
  });
}

export function resolveHyperFramesFfprobePath() {
  return resolveTool({
    override: process.env.HYPERFRAMES_FFPROBE_PATH || process.env.FFPROBE_PATH,
    systemCommand: 'ffprobe',
    packagedPath: ffprobeStatic
  });
}
