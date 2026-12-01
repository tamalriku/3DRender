import { pathToFileURL } from 'node:url';

export function supportsNodeVersion(version) {
  const match = String(version).match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const [, major, minor] = match.map(Number);
  return major > 22 || (major === 22 && minor >= 19);
}

export function checkNodeVersion(version = process.version) {
  if (supportsNodeVersion(version)) return true;
  throw new Error(`This project requires Node.js 22.19 or newer; detected ${version}. Run setup.ps1 on Windows or setup.sh on macOS/Linux to install a compatible project-local runtime.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    checkNodeVersion();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
