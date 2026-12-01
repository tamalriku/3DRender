import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(rootDir, '.sfx-library.local.json');
const bundledSfxFolder = path.join(rootDir, 'assets', 'sfx', 'VideoEditingSFX - Free Pack');
const audioExtensions = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.aif', '.aiff', '.opus', '.webm']);
const MAX_LIBRARY_FILES = 5000;
let cachedCatalog = [];
let cachedPaths = new Map();
let cachedAt = 0;

async function configuredFolders() {
  const folders = [];
  const configured = await fs.readFile(configPath, 'utf8').catch(() => null);
  if (configured) {
    try {
      const data = JSON.parse(configured);
      if (Array.isArray(data.folders)) folders.push(...data.folders);
    } catch { /* An invalid local config should not prevent uploaded audio from working. */ }
  }
  const environmentFolders = (process.env.FRAMEFORGE_SFX_DIRS || '').split(path.delimiter).filter(Boolean);
  folders.push(...environmentFolders.map((folder) => ({ name: path.basename(folder), path: folder })));
  // This small CC0 pack ships with the project so new clones have a ready-to-use library.
  // Avoid showing it twice when a user already configured their own copy of this pack.
  const bundledName = path.basename(bundledSfxFolder).toLowerCase();
  if (!folders.some((folder) => String(folder.name || path.basename(folder.path)).toLowerCase() === bundledName)) {
    folders.unshift({ name: `${path.basename(bundledSfxFolder)} (CC0)`, path: bundledSfxFolder });
  }
  return folders
    .filter((folder) => typeof folder?.path === 'string' && folder.path.trim())
    .map((folder) => ({ name: String(folder.name || path.basename(folder.path)), path: path.resolve(folder.path) }))
    .filter((folder, index, all) => all.findIndex((item) => item.path.toLowerCase() === folder.path.toLowerCase()) === index);
}

async function collectFiles(directory, category, found) {
  if (found.length >= MAX_LIBRARY_FILES) return;
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (found.length >= MAX_LIBRARY_FILES) break;
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await collectFiles(fullPath, category, found);
    else if (entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase())) {
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat) continue;
      const id = createHash('sha256').update(`${fullPath.toLowerCase()}\0${stat.size}\0${stat.mtimeMs}`).digest('hex').slice(0, 32);
      found.push({ id, name: entry.name, category, size: stat.size, extension: path.extname(entry.name).toLowerCase(), path: fullPath });
    }
  }
}

export async function getSfxLibrary({ refresh = false } = {}) {
  if (!refresh && Date.now() - cachedAt < 30_000) return cachedCatalog;
  const folders = await configuredFolders();
  const found = [];
  for (const folder of folders) await collectFiles(folder.path, folder.name, found);
  found.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  cachedPaths = new Map(found.map((item) => [item.id, item.path]));
  cachedCatalog = found.map(({ path: _privatePath, ...publicItem }) => publicItem);
  cachedAt = Date.now();
  return cachedCatalog;
}

export async function getSfxLibraryPath(id) {
  await getSfxLibrary();
  let filePath = cachedPaths.get(String(id));
  if (!filePath) {
    await getSfxLibrary({ refresh: true });
    filePath = cachedPaths.get(String(id));
  }
  if (!filePath) return null;
  const stat = await fs.stat(filePath).catch(() => null);
  return stat?.isFile() ? filePath : null;
}
