import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

export async function renderFrames({ serverUrl, code, fps, duration, width, height, framesDir, onProgress = () => {}, onGpuStatus = () => {} }) {
  await fs.mkdir(framesDir, { recursive: true });
  const totalFrames = Math.ceil(fps * duration);
  const browserArgs = ['--enable-webgl', '--enable-gpu', '--ignore-gpu-blocklist'];
  if (process.platform === 'win32') browserArgs.push('--use-angle=d3d11');
  const browser = await chromium.launch({ headless: true, args: browserArgs });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(15000);
    await page.goto(`${serverUrl}/render-host.html`, { waitUntil: 'load' });
    await page.evaluate(() => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Scene runner did not become ready.')), 10000);
      const onMessage = (event) => {
        if (event.source !== document.querySelector('#runner').contentWindow || event.data?.type !== 'ready') return;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve();
      };
      window.addEventListener('message', onMessage);
      document.querySelector('#runner').contentWindow.postMessage({ type: 'ping' }, '*');
    }));
    await page.evaluate(({ code: sceneCode, width: w, height: h, duration: clipDuration }) => new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => reject(new Error('Scene initialization timed out.')), 15000);
      const onMessage = (event) => {
        if (event.source !== document.querySelector('#runner').contentWindow || event.data?.id !== id) return;
        if (event.data.type === 'loaded') {
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          resolve();
        } else if (event.data.type === 'error') {
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          reject(new Error(event.data.message));
        }
      };
      window.addEventListener('message', onMessage);
      document.querySelector('#runner').contentWindow.postMessage({ type: 'load', id, code: sceneCode, width: w, height: h, duration: clipDuration, autoPlay: false }, '*');
    }), { code, width, height, duration });
    const gpuStatus = await page.evaluate(() => window.renderGpuStatus || null);
    if (gpuStatus) onGpuStatus(gpuStatus);

    for (let i = 0; i < totalFrames; i += 1) {
      const time = i / fps;
      await page.evaluate((seconds) => new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => reject(new Error(`Frame at ${seconds.toFixed(3)}s timed out.`)), 10000);
        const onMessage = (event) => {
          if (event.source !== document.querySelector('#runner').contentWindow || event.data?.id !== id) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          if (event.data.type === 'error') reject(new Error(event.data.message));
          else if (event.data.type === 'rendered') resolve();
        };
        window.addEventListener('message', onMessage);
        document.querySelector('#runner').contentWindow.postMessage({ type: 'seek', id, time: seconds }, '*');
      }), time);
      const frameBase64 = await page.evaluate(() => new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => reject(new Error('Frame capture timed out.')), 15000);
        const onMessage = (event) => {
          if (event.source !== document.querySelector('#runner').contentWindow || event.data?.id !== id) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          if (event.data.type === 'error') {
            reject(new Error(event.data.message));
            return;
          }
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(new Error('Could not read the captured frame.'));
          reader.readAsDataURL(event.data.blob);
        };
        window.addEventListener('message', onMessage);
        document.querySelector('#runner').contentWindow.postMessage({ type: 'capture', id }, '*');
      }));
      await fs.writeFile(path.join(framesDir, `frame_${String(i).padStart(5, '0')}.png`), Buffer.from(frameBase64, 'base64'));
      onProgress({ completed: i + 1, total: totalFrames });
    }
    return totalFrames;
  } finally {
    await browser.close();
  }
}
