# Frameforge — Three.js Scene Studio

Frameforge is a local browser app for building and previewing Three.js scenes, stepping through their animation frame by frame, and exporting MP4 videos. It includes a JavaScript editor, a sandboxed WebGL preview, configurable video output, render progress, and optional GPU accelerated encoding.

This guide covers installation, everyday use, the scene authoring contract, rendering behavior, API endpoints, and troubleshooting.

## What the app does

- Edits JavaScript with syntax highlighting, line numbers, and local browser autosave.
- Opens `.js` and `.mjs` files with the **Open JS file** button or by dropping a file onto the editor. Scene files are limited to 1 MB.
- Runs a scene in an isolated preview frame and supports play, pause, timeline seeking, and single-frame stepping with the **‹ / ›** buttons or the left and right arrow keys.
- Detects common numeric duration declarations in scene code and updates the Duration control automatically. You can also set the duration manually.
- Captures deterministic frames and exports them as an H.264 MP4.
- Reports the WebGL graphics adapter and available FFmpeg hardware encoders.
- Uses NVIDIA NVENC or AMD AMF when available, with another available hardware encoder or the CPU encoder as a fallback.

## Requirements

- Node.js 20 or newer
- FFmpeg available on `PATH` (including an H.264 encoder) or the `FFMPEG_PATH` environment variable set to its executable
- Playwright Chromium, installed with the setup command below
- A graphics driver and browser-supported WebGL adapter for hardware accelerated scene rendering

Hardware video encoding is optional. NVIDIA encoding needs an FFmpeg build with `h264_nvenc` support and a working NVIDIA driver. AMD encoding needs a build with `h264_amf` support and a working AMD driver. If neither can start, the app attempts to encode with `libx264` on the CPU.

## Install and run

From the project folder, run these commands in PowerShell:

```powershell
npm install
npx playwright install chromium
npm start
```

Then open [http://127.0.0.1:3000](http://127.0.0.1:3000). Keep the terminal running while using the studio. Press `Ctrl+C` in that terminal to stop the server.

If FFmpeg is installed but not on `PATH`, set its executable path before starting the app:

```powershell
$env:FFMPEG_PATH = 'C:\tools\ffmpeg\bin\ffmpeg.exe'
npm start
```

## Use the studio

### Load or edit a scene

Write code in the left editor, select **Open JS file**, or drag a JavaScript file onto the editor. The editor autosaves the source in this browser’s local storage. The app does not upload your source to an external service.

Select **Run preview** to load the current source. Fix any error shown in the status area, then run it again. The preview controls let you play or pause, scrub the timeline, and step one frame at a time. Click inside the preview to give it keyboard focus before using ← or →. The adjacent **‹** and **›** buttons step frames without needing keyboard focus.

### Set the output

Choose the output shape, resolution, frame rate, and clip duration before selecting **Render MP4**.

| Setting | Options | Notes |
| --- | --- | --- |
| Aspect ratio | 16:9, 9:16, 1:1, 4:3, 3:4 | Landscape, portrait, square, and classic formats |
| Quality | 720p, 1080p, 1440p, 4K | The selected value sets the longer image edge |
| Frame rate | 24, 30, 60 FPS | The selected rate is used for deterministic frame sampling and export |
| Duration | 1–60 seconds | Accepts tenths of a second; numeric duration declarations in the scene can update this field |

Example dimensions:

| Quality | 16:9 landscape | 9:16 portrait |
| --- | --- | --- |
| 720p | 1280 × 720 | 720 × 1280 |
| 1080p | 1920 × 1080 | 1080 × 1920 |
| 1440p | 2560 × 1440 | 1440 × 2560 |
| 4K | 3840 × 2160 | 2160 × 3840 |

After rendering, use the **Download MP4** link under the preview. The render progress display reports frame capture, encoding, and the encoder that completed the export.

### Automatic duration detection

The editor looks for a numeric duration in common scene patterns, including:

```js
export const CONFIG = { fps: 24, duration: 48.5 };
const DURATION = 30;
const clipDuration = 12;
```

Supported patterns include `CONFIG.duration`, a `DURATION`/`CLIP_DURATION`/`VIDEO_DURATION` constant, `clipDuration` or `videoDuration`, a numeric `duration` constant, and a numeric `duration:` property. Values must be from 1 to 60 seconds. If a scene calculates its duration dynamically or uses another naming convention, enter it in the Duration field yourself.

## Scene authoring contract

The editor loads the source as an ES module. Export a `createScene` function. Frameforge provides the Three.js module and the scene, camera, and renderer instances:

```js
export function createScene({ THREE, scene, camera, renderer }) {
  scene.background = new THREE.Color(0x10131e);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 2));

  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ color: 0x8b7bff })
  );
  scene.add(cube);
  camera.position.set(0, 0, 4);

  return {
    update(timeSeconds) {
      cube.rotation.y = timeSeconds;
      cube.rotation.x = timeSeconds * 0.4;
    }
  };
}
```

`createScene` may return an object with an `update(timeSeconds)` method. The app calls this method with the requested time before drawing a preview frame or capturing an export frame. Build the frame state from the supplied time so seeking and export produce repeatable results; avoid animation that depends only on wall-clock time or accumulated deltas.

The renderer and camera are created by the host. Configure the supplied camera (position, field of view, projection) instead of creating a second scene or renderer. Three.js is provided as the `THREE` argument; do not add a bare `import 'three'` to pasted code. Keep scene source self-contained because it is loaded from a temporary browser module URL.

The preview iframe uses `sandbox="allow-scripts"`. Scene code can render inside its own frame but does not receive access to the parent page’s DOM or local storage.

## GPU detection and encoding

Frameforge reports two related things:

1. **Graphics adapter:** Chromium’s WebGL renderer string identifies the adapter used to draw the scene. On Windows, Chromium is launched with D3D11 ANGLE and GPU acceleration flags. Driver availability and system GPU selection determine which adapter Chromium uses.
2. **Video encoder:** FFmpeg is asked to encode a small test frame with `h264_nvenc` and `h264_amf`. The status badge shows encoders that pass the probe. For an export, Frameforge prefers the encoder matching the detected NVIDIA or AMD adapter, then tries another available hardware encoder, and finally `libx264`.

The GPU badge indicates the WebGL adapter; the encoder badge indicates which FFmpeg hardware encoders are available. The progress message and final render result identify the encoder actually used. Hardware encoding speeds up video compression; it does not replace scene rendering or guarantee that every scene renders faster.

To use a GPU encoder, make sure the installed FFmpeg build includes its encoder and that its driver is installed. A GPU can be visible to WebGL while FFmpeg’s matching encoder is unavailable.

## HTTP API

The local Express server exposes a small API used by the studio UI:

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Returns `{ "ok": true }` when the server is running |
| `GET /api/gpu` | Returns availability and probe details for NVIDIA NVENC and AMD AMF |
| `GET /api/render/progress` | Returns the current render status, stage, percentage, frame counts, detected GPU, and encoder when known |
| `POST /api/render` | Renders a scene and returns the MP4 URL and output settings |

Example render request:

```json
{
  "code": "export function createScene({ THREE, scene, camera }) { scene.background = new THREE.Color(0x10131e); camera.position.z = 4; return { update(time) {} }; }",
  "aspectRatio": "16:9",
  "quality": "1080p",
  "fps": 30,
  "duration": 5
}
```

The render endpoint accepts a JSON body with `code`, `aspectRatio`, `quality`, `fps`, and `duration`. The source limit is 1 MB; frame rate must be an integer from 1 to 60, and duration must be from 1 to 60 seconds. Normal UI selections are 24, 30, and 60 FPS. Only one export runs at a time; an overlapping request receives HTTP `429`.

Successful responses include `videoUrl`, `frames`, `width`, `height`, `fps`, and the FFmpeg `encoder` name. Poll `/api/render/progress` while rendering to display progress. Rendered MP4 files are served from `/output/`.

## Project layout

| Path | Description |
| --- | --- |
| `server.js` | Express server, request validation, encoder probing, and render orchestration |
| `render.js` | Playwright frame capture from the deterministic scene preview |
| `public/index.html` | Editor, output controls, preview controls, and render status UI |
| `public/runner.html` | Sandboxed Three.js runtime and playback/frame-seeking bridge |
| `public/render-settings.js` | Supported quality and aspect-ratio dimension calculations |
| `test/integration.test.js` | Browser and MP4 integration checks |
| `spinlaunch-renderer.js` | Self-contained example scene adapted for Frameforge |
| `output/` | Generated MP4 files; ignored by Git except for `.gitkeep` |

## Tests

Run the integration suite with:

```powershell
npm test
```

The suite uses Playwright Chromium and FFmpeg. It checks the editor and preview, output dimension settings, render progress, and the resulting MP4. Hardware-specific checks require a machine and FFmpeg build with an active supported GPU adapter/encoder.

## Troubleshooting

### The preview is blank or reports WebGL errors

- Update the graphics driver and restart the app/browser.
- Confirm the detected renderer in the GPU badge. A software renderer can be much slower.
- Close other applications that may be using most of the GPU memory.
- If Chromium cannot use hardware WebGL on the machine, preview and export may still work through its software renderer, but slowly.

### A scene fails to load

- Confirm it exports `createScene({ THREE, scene, camera, renderer })`.
- Read the scene error shown below the editor; syntax and runtime errors are reported there.
- Remove bare imports such as `import * as THREE from 'three'`; use the provided `THREE` parameter.
- Keep files below the 1 MB source limit and use browser-supported Canvas/WebGL APIs.

### FFmpeg or GPU encoder errors

- If FFmpeg is missing, install it and add it to `PATH`, or set `FFMPEG_PATH` before starting Frameforge.
- The `/api/gpu` probe explains why an NVENC or AMF encoder is unavailable.
- Verify that your FFmpeg build includes `h264_nvenc` (NVIDIA) or `h264_amf` (AMD), and install the current GPU driver.
- If hardware encoding fails during the export, Frameforge tries another available encoder and then the CPU encoder. CPU rendering/encoding can take longer, especially at 4K or high frame rates.

### The render takes a long time

Render time depends on scene complexity, resolution, duration, and FPS. A 60-second export at 60 FPS captures up to 3,600 frames. Try a lower resolution or frame rate for a faster draft, then increase the settings for the final render.
