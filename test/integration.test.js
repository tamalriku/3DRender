import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { injectPreviewRuntime } from '../hyperframes-service.js';
import { startServer } from '../server.js';
import { getAspectDimensions, resolveOutputDimensions } from '../public/render-settings.js';
import { resolveFfprobePath } from '../media-tools.js';

const execFileAsync = promisify(execFile);
let server;
let baseUrl;
let browser;

before(async () => {
  server = startServer(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: true,
    args: ['--enable-webgl', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])]
  });
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
});

const sceneCode = `export function createScene({ THREE, scene, camera }) {
  scene.background = new THREE.Color(0x10131e);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 2));
  const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x8b7bff }));
  scene.add(cube);
  camera.position.z = 4;
  return { update(time) { cube.rotation.y = time; } };
}`;

test('serves the studio and runs its scene in the sandboxed preview', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(baseUrl);
  assert.match(await page.title(), /Frameforge/);
  await page.locator('.CodeMirror .cm-keyword').first().waitFor();
  assert.ok(await page.locator('.CodeMirror .CodeMirror-linenumber').count() > 1, 'editor should show line numbers');
  await page.waitForFunction(() => !document.querySelector('#gpuStatus').textContent.includes('Checking'));
  await page.waitForFunction(() => !document.querySelector('#encoderStatus').textContent.includes('Checking'));
  assert.ok(await page.locator('#gpuStatus').getAttribute('title'));
  assert.match(await page.locator('#gpuStatus').innerText(), /(AMD|NVIDIA) GPU · active/);
  assert.deepEqual(await page.locator('#aspectRatio option').allTextContents(), [
    '16:9 Landscape', '9:16 Portrait', '1:1 Square', '4:3 Classic', '3:4 Portrait'
  ]);
  assert.deepEqual(await page.locator('#quality option').allTextContents(), ['720p', '1080p', '1440p', '4K']);
  assert.deepEqual(await page.locator('#fps option').allTextContents(), ['24 FPS', '30 FPS', '60 FPS']);
  await page.locator('#aspectRatio').selectOption('9:16');
  await page.locator('#quality').selectOption('4k');
  await page.locator('#fps').selectOption('24');
  assert.match(await page.locator('#previewInfo').innerText(), /^9:16/);
  assert.equal(await page.locator('#exportInfo').innerText(), '4K · 2160 × 3840 · 24 FPS');
  await page.locator('#aspectRatio').selectOption('16:9');
  await page.locator('#quality').selectOption('720p');
  await page.locator('#fps').selectOption('30');
  assert.equal(await page.frameLocator('#preview').locator('canvas').count(), 1);
  assert.equal(await page.frameLocator('#preview').locator('body').evaluate(() => {
    try { void parent.document.title; return true; } catch { return false; }
  }), false, 'sandboxed scene code must not read the parent document');
  await page.locator('#previewBtn').click();
  await page.locator('#status').getByText('Preview is ready.').waitFor({ timeout: 10000 });
  await page.locator('#duration').fill('1');
  await page.locator('#renderBtn').click();
  await page.locator('#renderProgress').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#progressPercent').textContent === '100%', { timeout: 30000 });
  assert.match(await page.locator('#progressLabel').innerText(), /(AMD AMF|NVIDIA NVENC) GPU encoder used|CPU encoder used/);
  assert.match(await page.locator('#status').innerText(), /ready to download/);
  assert.deepEqual(errors, []);
  const previewVideoPath = path.join(process.cwd(), 'output', path.basename(await page.locator('#downloadArea a').getAttribute('href')));
  await page.close();
  await fs.rm(previewVideoPath, { force: true });
});

test('HyperFrames preview controls play, pause, seek, and step one frame with arrow keys', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const runtimePath = path.join(process.cwd(), 'node_modules', '@hyperframes', 'player', 'dist', 'hyperframe.runtime.iife.js');
  const previewHtml = injectPreviewRuntime(`<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; worker-src 'self' blob:">
    <style>html,body{margin:0;background:#10131e}#root{position:relative;width:1920px;height:1080px;overflow:hidden;color:white}#motion{position:absolute;left:400px;top:400px;width:200px;height:200px;background:#8b7bff;animation:move 5s linear both}@keyframes move{to{transform:translateX(500px)}}</style>
    </head><body>
    <main id="root" data-composition-id="main" data-start="0" data-duration="5" data-width="1920" data-height="1080" data-fps="30" data-no-timeline><div id="motion"></div></main>
    </body></html>`);
  const previewServer = createServer((request, response) => {
    if (request.url === '/preview/index.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(previewHtml);
    } else if (request.url === '/__frameforge/hyperframe.runtime.iife.js') {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      createReadStream(runtimePath).pipe(response);
    } else {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise((resolve, reject) => {
    previewServer.once('listening', resolve);
    previewServer.once('error', reject);
    previewServer.listen(0, '127.0.0.1');
  });
  const previewUrl = `http://127.0.0.1:${previewServer.address().port}/preview/index.html`;
  await page.route('**/api/hyperframes/validate', async (route) => {
    await route.fulfill({ json: {
      jobId: 'preview-test', status: 'validated', previewUrl, previewRuntime: 'bundled-v1',
      composition: { width: 1920, height: 1080, duration: 5, fps: 30 }, errors: [], warnings: [], report: null
    } });
  });
  try {
    await page.goto(`${baseUrl}/hyperframes`);
    await page.locator('#validateBtn').click();
    await page.waitForFunction(() => !document.querySelector('#previewPlayBtn').disabled, null, { timeout: 15000 });

    await page.locator('#nextFrameBtn').click();
    assert.ok(Math.abs(Number(await page.locator('#previewSeek').inputValue()) - 1 / 30) < 0.000001);
    assert.match(await page.locator('#previewTime').innerText(), /00:00\.03/);
    await page.keyboard.press('ArrowRight');
    assert.ok(Math.abs(Number(await page.locator('#previewSeek').inputValue()) - 2 / 30) < 0.000001);
    await page.keyboard.press('ArrowLeft');
    assert.ok(Math.abs(Number(await page.locator('#previewSeek').inputValue()) - 1 / 30) < 0.000001);

    await page.locator('#previewPlayBtn').click();
    assert.equal(await page.locator('#hyperframesPlayer').evaluate((element) => element.paused), false);
    await page.locator('#previewPlayBtn').click();
    assert.equal(await page.locator('#hyperframesPlayer').evaluate((element) => element.paused), true);
  } finally {
    await page.close();
    await new Promise((resolve) => previewServer.close(resolve));
  }
});

test('rejects invalid settings and renders a playable MP4', async () => {
  assert.deepEqual(getAspectDimensions('9:16', 1280), { width: 720, height: 1280 });
  assert.deepEqual(resolveOutputDimensions('4k', '16:9'), { width: 3840, height: 2160 });
  assert.deepEqual(resolveOutputDimensions('720p', '1:1'), { width: 1280, height: 1280 });
  const invalid = await fetch(`${baseUrl}/api/render`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: sceneCode, fps: 0, duration: 1, width: 1280, height: 720 })
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /FPS/);

  const gpuInfo = await (await fetch(`${baseUrl}/api/gpu`)).json();
  assert.ok(Array.isArray(gpuInfo.encoders));
  assert.deepEqual(gpuInfo.encoders.map(({ codec }) => codec), ['h264_nvenc', 'h264_amf']);
  assert.ok(gpuInfo.encoders.every(({ available }) => typeof available === 'boolean'));

  const responsePromise = fetch(`${baseUrl}/api/render`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: sceneCode, fps: 24, duration: 1, quality: '4k', aspectRatio: '16:9' })
  });
  let progress;
  for (let attempt = 0; attempt < 1200; attempt += 1) {
    progress = await (await fetch(`${baseUrl}/api/render/progress`)).json();
    if (progress.status === 'complete' || progress.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const response = await responsePromise;
  const result = await response.json();
  progress = await (await fetch(`${baseUrl}/api/render/progress`)).json();
  assert.equal(response.status, 200, result.error);
  assert.equal(result.frames, 24);
  assert.equal(result.width, 3840);
  assert.equal(result.height, 2160);
  assert.ok(['h264_nvenc', 'h264_amf', 'libx264'].includes(result.encoder));
  assert.equal(progress.completed, 24, 'render endpoint should report completed frame count');
  assert.equal(progress.percent, 100, 'render endpoint should report completed progress');
  assert.ok(progress.gpu?.hardwareActive, `headless renderer did not report hardware acceleration: ${JSON.stringify(progress.gpu)}`);
  assert.ok(progress.gpu?.amdRecognized || progress.gpu?.nvidiaRecognized, `AMD or NVIDIA adapter was not identified: ${JSON.stringify(progress.gpu)}`);
  assert.equal(progress.status, 'complete');
  const videoPath = path.join(process.cwd(), 'output', path.basename(result.videoUrl));
  try {
    const stat = await fs.stat(videoPath);
    assert.ok(stat.size > 1000, `Expected a non-empty MP4, got ${stat.size} bytes`);
    const { stdout } = await execFileAsync(resolveFfprobePath(), [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height',
      '-show_entries', 'format=duration', '-of', 'json', videoPath
    ], { windowsHide: true });
    const probe = JSON.parse(stdout);
    assert.equal(probe.streams[0].codec_name, 'h264');
    assert.equal(probe.streams[0].width, 3840);
    assert.equal(probe.streams[0].height, 2160);
    assert.ok(Number(probe.format.duration) >= 0.95 && Number(probe.format.duration) <= 1.05);
  } finally {
    await fs.rm(videoPath, { force: true });
  }
});
