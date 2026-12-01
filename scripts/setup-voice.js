import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = path.join(root, '.runtime');
const venv = path.join(runtime, 'voice-service-venv');
const windows = process.platform === 'win32';
const python = path.join(venv, windows ? 'Scripts' : 'bin', windows ? 'python.exe' : 'python');
const modelRevision = '5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18';
const modelAssets = {
  't3_mtl23ls_v3.safetensors': { size: 2143989928, sha256: '5abca8321ede76f8e61f1cc0d19aea6c946b28871017ce8726f8a69203f05953' },
  's3gen.pt': { size: 1057165844, sha256: '9b9ff07e60b20c136e2b1b3d7563a24604e8d2c4c267888d1ee929dd0151d2a3' },
  've.pt': { size: 5698626, sha256: '4b16d836bc598509860f6fa068165a8bb5e9ac84f05582dfcf278a5a372879f1' },
  'conds.pt': { size: 107374, sha256: '6552d70568833628ba019c6b03459e77fe71ca197d5c560cef9411bee9d87f4e' },
  'grapheme_mtl_merged_expanded_v1.json': { size: 69989, sha256: '69632f47220a788a52ce2661d096453c5655e9bf25289d89a8d832c46ee07dbf' },
};
const requiredModelFiles = Object.keys(modelAssets);
const minimumFreeBytes = 5 * 1024 ** 3;
const strictSetup = process.argv.includes('--strict');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0] || ''} failed with exit code ${result.status}.`);
}

function probe(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : '';
}

function getPythonCommand() {
  if (process.env.FRAMEFORGE_PYTHON) return { command: process.env.FRAMEFORGE_PYTHON, prefix: [] };
  if (windows && probe('py', ['-3.11', '--version'])) return { command: 'py', prefix: ['-3.11'] };
  for (const command of windows ? ['python'] : ['python3.11', 'python3', 'python']) {
    const version = probe(command, ['--version']);
    if (/Python 3\.(10|11|12)\./.test(version)) return { command, prefix: [] };
  }
  return null;
}

function modelDirFromRegistry() {
  const registryPath = path.join(root, 'voice-service', 'registry', 'registry.json');
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  const model = registry.models?.find((entry) => entry.provider === 'chatterbox');
  if (!model?.modelId || !/^[-\w.]+\/[-\w.]+$/.test(model.modelId)) {
    throw new Error('The built-in Chatterbox model ID in the local registry is invalid.');
  }
  return { modelId: model.modelId, version: model.version };
}

function modelIsReady(modelDir) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(modelDir, 'frameforge-install.json'), 'utf8'));
    if (marker.revision !== modelRevision || marker.modelId !== 'ResembleAI/chatterbox' || marker.sha256Verified !== true) return false;
    return requiredModelFiles.every((name) => {
      try { return fs.statSync(path.join(modelDir, name)).isFile() && fs.statSync(path.join(modelDir, name)).size === modelAssets[name].size; }
      catch { return false; }
    });
  } catch {
    return false;
  }
}

async function verifyModelFiles(modelDir) {
  for (const [name, expected] of Object.entries(modelAssets)) {
    const file = path.join(modelDir, name);
    const stats = fs.statSync(file);
    if (stats.size !== expected.size) throw new Error(`${name} has an unexpected file size (${stats.size} bytes).`);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex') !== expected.sha256) throw new Error(`SHA-256 verification failed for ${name}; the file was not activated.`);
  }
}

function servicePackagesReady(pythonPath) {
  return probe(pythonPath, ['-c', "import importlib.util; print('yes' if all(importlib.util.find_spec(m) for m in ('fastapi','uvicorn','numpy','soundfile','librosa','chatterbox','huggingface_hub','truststore')) else 'no')"]) === 'yes';
}

function checkDiskSpace(target) {
  try {
    const info = fs.statfsSync(target);
    const freeBytes = Number(info.bavail) * Number(info.bsize);
    if (freeBytes < minimumFreeBytes) {
      throw new Error(`Voice setup needs at least 5 GB free for the Python runtime and model download; only ${(freeBytes / 1024 ** 3).toFixed(1)} GB is available.`);
    }
  } catch (error) {
    if (error.message.includes('needs at least')) throw error;
    // Some Node/OS combinations cannot report disk space; the model downloader still checks its destination.
  }
}

async function main() {
  if (process.env.FRAMEFORGE_SKIP_VOICE_SETUP === '1') {
    console.log('Voice model setup skipped (FRAMEFORGE_SKIP_VOICE_SETUP=1).');
    return;
  }

  const { modelId, version } = modelDirFromRegistry();
  const modelDir = path.join(runtime, 'voice-models', 'chatterbox', 'active');
  fs.mkdirSync(runtime, { recursive: true });
  const modelReady = modelIsReady(modelDir);

  const pythonCommand = getPythonCommand();
  if (!pythonCommand) {
    if (strictSetup) throw new Error('Python 3.10–3.12 was not found. Install Python 3.11, then rerun npm run setup:voice.');
    console.warn('Voice Studio setup was skipped because Python 3.10–3.12 was not found. Install Python 3.11 and run npm start again; the rest of Frameforge remains available.');
    return;
  }

  if (!modelReady || !fs.existsSync(python)) checkDiskSpace(runtime);
  if (!fs.existsSync(python)) {
    console.log('Creating the project-local Voice Studio Python environment…');
    run(pythonCommand.command, [...pythonCommand.prefix, '-m', 'venv', venv]);
  }

  if (modelReady && servicePackagesReady(python)) {
    console.log(`Voice Studio is ready: Chatterbox ${version} is already installed.`);
    return;
  }
  if (!servicePackagesReady(python)) {
    console.log('Installing Voice Studio service and local Chatterbox dependencies…');
    run(python, ['-m', 'pip', 'install', '--use-feature=truststore', '--upgrade', 'pip']);
    run(python, ['-m', 'pip', 'install', '--use-feature=truststore', '-r', path.join(root, 'voice-service', 'requirements.txt')]);
    run(python, ['-m', 'pip', 'install', '--use-feature=truststore', 'chatterbox-tts==0.1.7', 'huggingface_hub', 'truststore']);
  }

  if (!modelIsReady(modelDir)) {
    console.log(`Downloading Chatterbox ${version} from ${modelId} (about 3.2 GB)…`);
    console.log('The Hugging Face downloader verifies file metadata and resumes cached transfers.');
    fs.mkdirSync(modelDir, { recursive: true });
    const downloadCode = "import sys,truststore; truststore.inject_into_ssl(); from huggingface_hub import snapshot_download; print(snapshot_download(repo_id=sys.argv[1], local_dir=sys.argv[2], revision=sys.argv[3], allow_patterns=sys.argv[4:]))";
    run(python, ['-c', downloadCode, modelId, modelDir, modelRevision, ...requiredModelFiles], { env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_XET: '1', HF_HUB_DOWNLOAD_TIMEOUT: '300', HF_HUB_ETAG_TIMEOUT: '60', HF_HOME: path.join(runtime, 'huggingface-cache') } });
  }

  await verifyModelFiles(modelDir);
  const marker = path.join(runtime, 'voice-models', 'chatterbox', 'active', 'frameforge-install.json');
  fs.writeFileSync(marker, JSON.stringify({ provider: 'chatterbox', modelId, version, revision: modelRevision, sha256Verified: true, installedAt: new Date().toISOString(), assets: modelAssets }, null, 2));
  console.log('Voice Studio setup complete. Restart Frameforge to start the local voice service.');
}

main().catch((error) => {
  console.error(`Voice Studio setup failed: ${error.message}`);
  console.error('Frameforge can still start without Voice Studio. Fix the setup issue and run npm run setup:voice to resume.');
  if (strictSetup) process.exitCode = 1;
});
