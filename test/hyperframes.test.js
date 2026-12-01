import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server.js';
import { closeHyperFramesService, injectPreviewRuntime, sanitizeOutputFilename, startHyperFramesPreviewServer, validateCompositionContract, validateHyperFramesProject } from '../hyperframes-service.js';

let server;
let baseUrl;

const composition = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><title>HyperFrames test</title></head>
<body>
  <main id="root" data-composition-id="main" data-start="0" data-duration="1" data-width="1920" data-height="1080" data-fps="24" data-no-timeline>
    <section id="title" class="clip" data-start="0" data-duration="1" data-track-index="1"><h1>Hello HyperFrames</h1></section>
  </main>
</body></html>`;
const styles = `body{margin:0;color:#fff;background:#10131e;font-family:Arial,sans-serif}#root{position:relative;width:1920px;height:1080px;overflow:hidden;background:#10131e}.clip{position:absolute;inset:0;display:grid;place-items:center}`;

function form(fields = {}) {
  const data = new FormData();
  data.append('indexHtml', fields.indexHtml ?? composition);
  data.append('stylesCss', fields.stylesCss ?? styles);
  data.append('scriptJs', fields.scriptJs ?? '');
  for (const asset of fields.assets || []) data.append('assets', asset.blob, asset.name);
  return data;
}

before(async () => {
  server = startServer(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  await closeHyperFramesService();
});

test('adds a separate HyperFrames page and navigates without replacing Three.js', async () => {
  const [threePage, hyperframesPage] = await Promise.all([fetch(baseUrl), fetch(`${baseUrl}/hyperframes`)]);
  assert.equal(threePage.status, 200);
  assert.match(await threePage.text(), /href="\/hyperframes"/);
  assert.equal(hyperframesPage.status, 200);
  const html = await hyperframesPage.text();
  assert.match(html, /hyperframes-player/);
  assert.match(html, /id="validateBtn"/);
  assert.match(html, /id="renderBtn"/);
  assert.match(html, /id="previewPlayBtn"/);
  assert.match(html, /id="previousFrameBtn"/);
  assert.match(html, /id="nextFrameBtn"/);
  assert.match(html, /id="previewSeek"/);
  assert.match(html, /result\.previewRuntime !== 'bundled-v1'/);
  assert.match(html, /event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight'/);
  assert.match(html, /player\.seek\(target\)/);
});

test('validates the composition contract and sanitizes output names', () => {
  assert.deepEqual(validateCompositionContract('<html><body>No root</body></html>').errors, ['The composition must include an element with data-composition-id.']);
  assert.deepEqual(validateCompositionContract(composition).errors, []);
  assert.equal(sanitizeOutputFilename('../my final.mp4'), 'my final.mp4');
  assert.throws(() => sanitizeOutputFilename('...'), /filename/);
});

test('injects the player runtime into preview HTML while leaving render source independent', () => {
  const html = '<!doctype html><html><head><title>Preview</title></head><body><main id="root"></main></body></html>';
  const previewHtml = injectPreviewRuntime(html);
  assert.match(previewHtml, /<head><title>Preview<\/title><script src="\/__frameforge\/hyperframe\.runtime\.iife\.js"><\/script>/);
  assert.equal(injectPreviewRuntime(previewHtml), previewHtml, 'the runtime should not be injected twice');
  assert.equal(html.includes('hyperframe.runtime.iife.js'), false, 'the stored render source remains untouched');
});

test('serves the cached preview runtime as a compressed local script', async () => {
  const preview = await startHyperFramesPreviewServer();
  const response = await fetch(`http://127.0.0.1:${preview.address().port}/__frameforge/hyperframe.runtime.iife.js`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.match(await response.text(), /__timelines|HyperFrames/i);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=86400');
});

test('rejects asset path traversal before writing a project', async () => {
  await assert.rejects(
    validateHyperFramesProject({ indexHtml: composition, stylesCss: styles, scriptJs: '' }, [
      { originalname: '../escape.png', size: 4, buffer: Buffer.from('test') }
    ]),
    /cannot contain folder paths/
  );
});

test('validates a project, renders an MP4 through HyperFrames, and serves a safe download', async (t) => {
  const uploaded = new Blob(['local asset'], { type: 'text/plain' });
  const validateResponse = await fetch(`${baseUrl}/api/hyperframes/validate`, { method: 'POST', body: form({ assets: [{ name: 'note.txt', blob: uploaded }] }) });
  const validation = await validateResponse.json();
  assert.equal(validateResponse.status, 200, JSON.stringify(validation));
  if (validation.status !== 'validated' && /Target closed|Chrome exited/.test(validation.report?.runtime?.findings?.map(({ message }) => message).join(' ') || '')) {
    t.skip('HyperFrames Chromium cannot start in this managed Windows environment; render/download integration needs a local browser session.');
    return;
  }
  assert.equal(validation.status, 'validated', JSON.stringify(validation));
  assert.equal(validation.composition.width, 1920);
  assert.equal(validation.composition.duration, 1);
  assert.match(validation.previewUrl, /^http:\/\/127\.0\.0\.1:\d+\//);
  assert.equal(JSON.stringify(validation).includes(os.tmpdir()), false, 'API response must not reveal temporary project paths');

  const invalidRender = await fetch(`${baseUrl}/api/hyperframes/render`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: validation.jobId, filename: 'video.mp4', quality: 'ultra' })
  });
  assert.equal(invalidRender.status, 400);
  assert.match((await invalidRender.json()).error, /quality/);

  const renderResponse = await fetch(`${baseUrl}/api/hyperframes/render`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: validation.jobId, filename: 'test-video.mp4', quality: 'draft' })
  });
  const render = await renderResponse.json();
  assert.equal(renderResponse.status, 202, JSON.stringify(render));
  let job;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const response = await fetch(`${baseUrl}/api/hyperframes/jobs/${render.jobId}`);
    job = await response.json();
    if (['completed', 'failed'].includes(job.status)) break;
  }
  assert.equal(job.status, 'completed', JSON.stringify(job));
  assert.equal(job.downloadUrl, `/api/hyperframes/downloads/${render.jobId}`);
  const video = await fetch(`${baseUrl}${job.downloadUrl}`);
  assert.equal(video.status, 200);
  assert.match(video.headers.get('content-type'), /video\/mp4/);
  assert.ok(Number(video.headers.get('content-length')) > 1000);
});
