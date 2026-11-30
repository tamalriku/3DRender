# Frameforge — Three.js Scene Studio

A local browser studio for running isolated Three.js scenes and exporting deterministic H.264 MP4 videos. The editor highlights JavaScript syntax, opens or accepts dropped `.js` and `.mjs` files, and includes a preview timeline with play, pause, and frame stepping. The studio reports the active WebGL adapter and shows per-frame render progress. When FFmpeg can initialize AMD AMF, encoding uses the AMD H.264 hardware encoder; exports fall back to CPU encoding when AMF cannot start.

## Requirements

- Node.js 20 or newer
- FFmpeg available on `PATH` (or set `FFMPEG_PATH` to the executable)
- Chromium installed for Playwright

## Start

```powershell
npm install
npx playwright install chromium
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The sample scene is ready to preview or render. Scene code runs inside an iframe with `sandbox="allow-scripts"`; it does not receive the parent page's DOM or storage access.

## Scene contract

Export `createScene` from the editor. It receives Three.js and the scene objects, and can return an `update(timeSeconds)` function for deterministic animation:

```js
export function createScene({ THREE, scene, camera, renderer }) {
  scene.background = new THREE.Color(0x10131e);
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ color: 0x8b7bff })
  );
  scene.add(mesh);
  camera.position.z = 4;
  return { update(time) { mesh.rotation.y = time; } };
}
```

The editor autosaves its source in local browser storage. Choose 16:9, 9:16, 1:1, 4:3, or 3:4; export at 720p, 1080p, 1440p, or 4K; and select 24, 30, or 60 FPS. Duration can be 1–60 seconds. Finished videos are written to `output/` and can be downloaded from the preview panel.

## Troubleshooting

- If Playwright's browser is missing, run `npx playwright install chromium`.
- If FFmpeg is missing, install FFmpeg or set `FFMPEG_PATH` to `ffmpeg.exe`.
- If WebGL fails on a headless machine, update graphics drivers or use a machine with software WebGL support.
