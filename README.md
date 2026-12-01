                                                                                          # 🎬 Frameforge

<div align="center">

### A local creative studio for Three.js, HyperFrames, and voiceovers

Create Three.js scenes and web compositions, make local voiceovers, preview your work, and export polished MP4s — all from your own computer.

![Node.js 22.19+](https://img.shields.io/badge/Node.js-22.19%2B-339933?logo=node.js&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-0.180-111111?logo=threedotjs&logoColor=white)
![H.264 MP4](https://img.shields.io/badge/Export-H.264%20MP4-8b5cf6)
![GPU encoding](https://img.shields.io/badge/GPU-NVENC%20%7C%20AMF-06a77d)

</div>

> ✨ **The short version:** build Three.js scenes or complete HTML/CSS/JavaScript compositions, preview and step through frames, choose your video format, then export. NVIDIA and AMD hardware encoders are used for the Three.js workflow when available, with a CPU fallback.

## 🧭 Find your way

[🚀 Install](#-install-and-run) · [🎞️ Use the studio](#-use-the-studio) · [🪄 HyperFrames](#-hyperframes-studio) · [🎙️ Voice Studio](#-voice-studio) · [🧩 Write a scene](#-scene-authoring-contract) · [⚡ GPU support](#-gpu-detection-and-encoding) · [🔌 API](#-http-api) · [🛠️ Troubleshooting](#-troubleshooting)

## ✨ What you can make

- 🎨 **Code with color.** A JavaScript editor with syntax highlighting, line numbers, and autosave in your browser.
- 📂 **Bring your own scene.** Open or drop a `.js` / `.mjs` file (up to 1 MB).
- ▶ **Shape the motion.** Preview, play, pause, scrub the timeline, and step frame by frame with **‹ / ›** or the arrow keys.
- ⏱️ **Skip the guesswork.** Numeric scene durations are detected and copied into the Duration setting.
- 🎥 **Choose your finish.** Export deterministic H.264 MP4 at your preferred shape, resolution, and frame rate.
- 🎙️ **Add voice and sound.** Upload or record narration, choose effects from your local SFX folders, and line up tracks before export.
- 🚀 **See what is accelerating.** Check the active WebGL adapter, available encoders, and render progress.
- 🪄 **Make full web compositions.** Use the HyperFrames studio for timed HTML, CSS, JavaScript, and local media assets.
- 🎙️ **Create voiceovers locally.** Write and split a VO script, choose a built-in voice or authorized voice profile, regenerate segments, and export WAV/MP3 plus timed scripts.
- 🗣️ **Compare a broad voice catalog.** Kokoro offers 54 local presets across eight languages. Its voice list is grouped in a collapsible section, and each card shows gender, region, and a suggested style. Selecting a voice highlights it without resetting the list position.
- 🧭 **Move between studios.** Three.js, HyperFrames, and Voice Studio are available from shared, centered navigation that adapts to smaller screens.

```mermaid
flowchart LR
    A[✍️ Write or open a scene] --> B[🖼️ Preview and refine]
    B --> C[📐 Choose shape, quality, FPS]
    C --> D[⚙️ Capture deterministic frames]
    D --> E[⚡ NVENC / AMF / CPU encode]
    E --> F[🎬 Download MP4]
    style A fill:#27234a,stroke:#9a8cff,color:#fff
    style B fill:#172a3d,stroke:#5ab8f5,color:#fff
    style C fill:#17392f,stroke:#5bd6a2,color:#fff
    style D fill:#392b1b,stroke:#ffbb66,color:#fff
    style E fill:#30203d,stroke:#ce8cff,color:#fff
    style F fill:#15372d,stroke:#56d99b,color:#fff
```

## 📦 Requirements

- Node.js 22.19 or newer (required by the HyperFrames CLI)
- npm downloads platform-specific FFmpeg and FFprobe binaries during dependency installation; a system FFmpeg build is optional
- Network access during setup to download Playwright Chromium and HyperFrames’ pinned Chromium runtime
- A graphics driver and browser-supported WebGL adapter for hardware accelerated scene rendering

> 💡 Hardware video encoding is optional. NVIDIA needs FFmpeg’s `h264_nvenc` encoder and a working NVIDIA driver. AMD needs `h264_amf` and a working AMD driver. If neither is available, Frameforge can encode with `libx264` on the CPU.

## 🚀 Install and run

Clone the repository, open a terminal in the project folder, and use the setup launcher for your system:

```powershell
.\setup.ps1
npm start
```

On macOS or Linux, run `bash ./setup.sh`, then `npm start`. The launchers check for Node.js 22.19 or newer. If it is missing or too old, they download the latest compatible Node.js 22 runtime into the ignored `.runtime` project folder, verify the archive checksum, and run `npm ci` with it. They do not change the system-wide Node.js installation or require administrator access. If Node.js is already supported, the launcher uses it. You can also run `npm ci` directly; its preinstall check stops with a clear message when Node.js is too old.

`npm ci` installs the exact dependency versions recorded in `package-lock.json`, including the `hyperframes` CLI, `@hyperframes/player`, Three.js, Express, Multer, CodeMirror, and Playwright. During installation it also downloads matching FFmpeg and FFprobe binaries for the current platform, plus both browser runtimes: Playwright Chromium for the Three.js editor/tests and HyperFrames’ pinned Chromium for HyperFrames preview/rendering. If Python 3.10–3.12 is installed, setup also creates a project-local Python environment, installs the Voice Studio service and Chatterbox runtime, and downloads the required Chatterbox model files (about 3.2 GB) into ignored `.runtime/`. Setup resumes through the model downloader’s cache if interrupted. Internet access and several GB of free disk space are required. If Python is missing, the rest of Frameforge still installs and runs; install Python 3.11, then run `npm run setup:voice`. Set `FRAMEFORGE_SKIP_VOICE_SETUP=1` before `npm ci` to skip the large optional download. Later starts check the files and skip completed setup. Run `npm run setup:browsers` to repair or refresh browser downloads.

The npm FFmpeg package includes common CPU and hardware encoders. Frameforge prefers a working FFmpeg already on `PATH`, which allows a machine’s custom build and its available NVIDIA NVENC or AMD AMF encoders to be used. If no system FFmpeg is available, it falls back to the npm-installed binary. FFmpeg and FFprobe packages download upstream GPL-3.0-or-later builds during installation; their license and build information are included beside each binary under `node_modules`.

Then open **[http://127.0.0.1:3000](http://127.0.0.1:3000)**. Keep the terminal open while Frameforge is running; press `Ctrl+C` there when you’re done.

To inspect HyperFrames prerequisites later, run `npx hyperframes doctor`. Its optional Whisper, local text-to-speech, and Docker checks are not required for this app’s local preview or MP4 rendering.

To select a custom FFmpeg build, set its paths before starting Frameforge. This is useful when the system build includes GPU encoders that the automatic binary does not expose. HyperFrames can use a matching FFprobe path as well:

```powershell
$env:FFMPEG_PATH = 'C:\tools\ffmpeg\bin\ffmpeg.exe'
$env:HYPERFRAMES_FFMPEG_PATH = $env:FFMPEG_PATH
$env:HYPERFRAMES_FFPROBE_PATH = 'C:\tools\ffmpeg\bin\ffprobe.exe'
npm start
```

## 🎞️ Use the studio

### 📂 Load or edit a scene

Write code in the left editor, select **Open JS file**, or drag a JavaScript file onto the editor. The editor autosaves the source in this browser’s local storage. The app does not upload your source to an external service.

Select **Run preview** to load the current source. Fix any error shown in the status area, then run it again. The preview controls let you play or pause, scrub the timeline, and step one frame at a time. Click inside the preview to give it keyboard focus before using ← or →. The adjacent **‹** and **›** buttons step frames without needing keyboard focus.

### 📐 Set the output

Choose the output shape, resolution, frame rate, and clip duration before selecting **Render MP4**.

| Setting | Options | Notes |
| --- | --- | --- |
| Aspect ratio | 16:9, 9:16, 1:1, 4:3, 3:4 | Landscape, portrait, square, and classic formats |
| Quality | 720p, 1080p, 1440p, 4K | The selected value sets the longer image edge |
| Frame rate | 24, 30, 60 FPS | The selected rate is used for deterministic frame sampling and export |
| Duration | 1–60 seconds | Accepts tenths of a second; numeric duration declarations in the scene can update this field |

Here are the exact dimensions for the most-used shapes:

| Quality | 16:9 landscape | 9:16 portrait |
| --- | --- | --- |
| 720p | 1280 × 720 | 720 × 1280 |
| 1080p | 1920 × 1080 | 1080 × 1920 |
| 1440p | 2560 × 1440 | 1440 × 2560 |
| 4K | 3840 × 2160 | 2160 × 3840 |

After rendering, use the **Download MP4** link under the preview. The render progress display reports frame capture, encoding, and the encoder that completed the export.

### 🎙️ Add voiceover and sound effects

Both the Three.js and HyperFrames pages include an audio track panel. You can upload an existing narration or sound, record narration through your microphone, or add a sound directly from the configured SFX library. Allow microphone access when the browser asks to record a voiceover. Each track has a start time, trim in/out, volume, and fade in/out controls. Turn **Preview audio** on to hear tracks alongside the animation while playing or scrubbing.

On the Three.js page, the final render combines the audio tracks with the MP4 after frame encoding. On the HyperFrames page, selected tracks are mixed into the finished HyperFrames video while preserving any audio already present in the composition. The video stream is copied during that mix, so the audio step does not repeat GPU video encoding.

Audio uploads support WAV, MP3, OGG, M4A, AAC, FLAC, AIFF, Opus, and WebM. Uploads are limited to 100 MB per file, 250 MB total per render, and 16 tracks. Sounds selected from the local SFX library are read directly by the app and do not count toward upload limits.

#### SFX library included with the app

The repository includes the **VideoEditingSFX Free Pack** in `assets/sfx/VideoEditingSFX - Free Pack`. It is CC0, so you can use, modify, and redistribute these sounds without attribution. The pack is indexed automatically after cloning; open **Browse SFX folders** on either editor page to search and preview it. The pack is about 39 MB and is stored directly in Git, so it is available with a normal clone without installing Git LFS. See [VideoEditingSFX](https://videoeditingsfx.com/sfx) for the original pack and license details.

You can add more folders from your computer: copy `.sfx-library.example.json` to `.sfx-library.local.json`, edit the folder paths, and restart Frameforge. The local file is ignored by Git. Alternatively, set `FRAMEFORGE_SFX_DIRS` to folder paths separated by the operating system’s path separator. Local packs stay on that computer and are not uploaded to GitHub.

Other packs used during development are not bundled because their redistribution terms are not confirmed. The Shutterstock office pack explicitly prohibits redistribution, and the terms for the supplied Social SFX pack have not been identified. Only add a pack to a public repository when its license permits redistribution.

### ⏱️ Automatic duration detection

The editor looks for a numeric duration in common scene patterns, including:

```js
export const CONFIG = { fps: 24, duration: 48.5 };
const DURATION = 30;
const clipDuration = 12;
```

Supported patterns include `CONFIG.duration`, a `DURATION`/`CLIP_DURATION`/`VIDEO_DURATION` constant, `clipDuration` or `videoDuration`, a numeric `duration` constant, and a numeric `duration:` property. Values must be from 1 to 60 seconds. If a scene calculates its duration dynamically or uses another naming convention, enter it in the Duration field yourself.

## 🪄 HyperFrames studio

Open **HyperFrames** from the top navigation or visit **[/hyperframes](http://127.0.0.1:3000/hyperframes)**. This workflow is designed for full compositions made from HTML, CSS, JavaScript, and local assets. It has separate editors for each code file, a live player, project validation, render settings, progress, and MP4 download.

## 🎙️ Voice Studio

Open **Voice Studio** from the centered top navigation or visit **[/voice-studio](http://127.0.0.1:3000/voice-studio)**. Write/paste narration, clean it, split it into editable segments, choose an installed local voice, and generate a combined WAV or MP3. Each segment can be reordered, edited, replayed, downloaded, or regenerated. Export the VO script as TXT, JSON, or SRT.

The built-in voice list includes Chatterbox and the optional **Kokoro** catalog. Expand the **Kokoro** dropdown to browse its 54 presets, then use the language filter or search field to narrow the list. Each Kokoro card shows the presented gender, language/region, and a **Suggested style** such as warm narration or storytelling. These style names are selection hints; voices can sound different to different listeners. Selecting a voice gives its card a contrasting teal highlight and keeps the dropdown at its current scroll position. Download the Kokoro model from the model action in its voice list; after installation, the local presets can generate audio without sending scripts to a cloud service. See Kokoro’s [official voice catalog](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md) for its published voice data.

Voice Studio runs through a separate Python service so the editor and video-rendering pages do not inherit machine-learning dependencies. Standard setup automatically creates `.runtime/voice-service-venv`, installs the local service and Chatterbox runtime, and downloads the model files into ignored `.runtime/voice-models`. You need Python 3.10–3.12, internet access, and about 5 GB of free disk space for setup. Run `npm run setup:voice` to retry or repair it; `FRAMEFORGE_SKIP_VOICE_SETUP=1` skips the large download. The [Voice Studio setup guide](http://127.0.0.1:3000/voice-service/README.md) covers additional providers and troubleshooting. Without Python, the video editors remain usable and Voice Studio reports that its local service is unavailable.

Kokoro and CosyVoice model downloads are available from their voice cards under **Built-in preset voices**. Kokoro downloads its pinned model and 54 bundled voice packs across eight languages, including both American and British English (about 400 MB), and installs its inference package plus English language data. CosyVoice downloads the pinned inference files (about 6.8 GB); its upstream inference runtime has separate dependencies and is not installed by this button, so downloaded weights alone do not make its voice ready. Model progress can be checked from the same card, and interrupted downloads resume from the local Hugging Face cache. Downloads are fetched from the official [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) and [CosyVoice 3](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) repositories.

The default is **commercial-compatible mode**. Chatterbox (MIT) is installed by the default setup. CosyVoice 3 (Apache-2.0) and Kokoro (Apache-2.0) are optional; F5-TTS is optional and its official pretrained weights are CC-BY-NC-4.0, so the service blocks it outside personal/non-commercial mode. Review each official model card and usage rights before installing. Optional registry updates use a user-configured trusted HTTPS source. Disk space, RAM/VRAM, and supported language coverage vary by model.

Reference recordings, scripts, profiles, and output remain on the local machine under ignored `.runtime/voice-storage`. Browser session UUIDs separate local profiles, but this single-user local app does not provide account authentication. Clone only a voice you own or have explicit permission to use. Keep the Python service bound to loopback. See the service guide for environment settings, update registry format, supported endpoints, model paths, and tests.

### Build a composition

The **index.html**, **styles.css**, and **script.js** tabs are saved in this browser’s local storage. Start from the built-in animated title template or paste your own composition. A valid project has a composition root with its identity, dimensions, start time, and duration declared in data attributes:

```html
<main id="root"
  data-composition-id="main"
  data-start="0"
  data-duration="8"
  data-width="1920"
  data-height="1080"
  data-fps="30">
  <h1 class="title">Hello, world</h1>
</main>
```

Use a finite timeline so every timestamp can be rendered deterministically. HyperFrames recognizes its timed clip attributes and CSS animations. For JavaScript-driven animation, register a paused GSAP timeline in `window.__timelines[compositionId]`; the player and renderer can then seek to each exact timestamp. Avoid `Date.now()`, unbounded loops, and animations that only advance with wall-clock time. A static composition can declare `data-no-timeline` on the root.

The starter template demonstrates a paused GSAP timeline. Its GSAP script is loaded from jsDelivr; if you work offline, replace that dependency with locally available code and upload any assets the composition references.

### Preview, validate, and render

Select **Quick validate** before previewing or rendering. It runs the official HyperFrames checker with three preview samples and focuses on source lint, runtime, layout, and motion checks so you can get to the preview sooner. The quick pass skips the slower craft and contrast reviews; run `npx hyperframes check <project-folder>` directly when you want the full review. A successful quick validation enables the isolated player preview and render action. Choose a render quality (`draft`, `looks`, or `delivery`), then select an output resolution when an aspect-ratio-compatible preset is available. Resolution presets are landscape, portrait, and square at 1080p, 1440p, and 4K. The renderer only permits upscaling to an integer multiple that keeps the composition’s aspect ratio.

The composition’s declared duration and frame rate are used by the renderer; there is no duration override in the current CLI. The status panel polls the render job and shows progress, completion, errors, and a generated MP4 download link. HyperFrames rendering uses its own Chromium and FFmpeg pipeline; the Three.js GPU encoder selection does not accelerate this separate path.

### Upload and reference assets

The asset area packages media and supporting files with your composition. Use **Choose files** to browse for files or drag them onto the area. The selected filenames appear below the control. Click **Validate** to upload the files into the temporary project used by the preview and renderer.

In your code, refer to each uploaded file by its filename with the `assets/` prefix. The app places every upload directly in that folder; you do not need to create or upload an `assets` directory.

**Use an image in CSS:**

```css
#root {
  background-image: url("assets/background.webp");
  background-size: cover;
  background-position: center;
}
```

**Show an image in HTML:**

```html
<img src="assets/logo.png" alt="Company logo">
```

**Add local audio or video:**

```html
<audio src="assets/music.mp3" controls></audio>
<video src="assets/intro.mp4" controls playsinline></video>
```

For predictable playback in an automatically rendered video, control audio/video timing from the composition timeline and make sure playback is allowed by the browser. For example, autoplaying video generally needs the `muted` attribute. Add `controls` while testing if you want playback controls in the preview.

**Load an uploaded font:**

```css
@font-face {
  font-family: "Brand Font";
  src: url("assets/brand-font.woff2") format("woff2");
  font-display: swap;
}

body {
  font-family: "Brand Font", sans-serif;
}
```

Accepted file types include PNG, JPG/JPEG, WebP, GIF, AVIF, SVG, MP3, WAV, OGG, M4A, AAC, FLAC, MP4, WebM, MOV, WOFF/WOFF2, TTF, OTF, JSON, and TXT. You can upload up to 16 files, each up to 20 MB, with a 40 MB limit for the full project. Upload individual files rather than folders. Filenames must be unique within the upload and cannot contain folder paths; avoid renaming a file in your code without also changing its reference.

Uploads are held in the server’s per-job temporary project. Revalidate after changing your source or selected assets so the preview and render use the latest files. Job files expire after one hour and are removed when the app server shuts down. Remote media can be unavailable in the isolated preview/render environment, so uploading the required files is the most reliable approach. Treat pasted scripts as executable code and use only compositions you trust.

### HyperFrames API

The local server exposes these endpoints for the page and integrations:

| Method and path | Purpose |
| --- | --- |
| `GET /hyperframes` | Opens the HyperFrames studio |
| `POST /api/hyperframes/validate` | Uploads source/assets, runs project checks, returns diagnostics and an isolated preview URL |
| `POST /api/hyperframes/render` | Starts rendering a previously validated job; returns HTTP `202` and a job ID |
| `GET /api/hyperframes/jobs/:jobId` | Returns validation/render status, progress, diagnostics, and a download URL when complete |
| `GET /api/hyperframes/downloads/:jobId` | Streams the completed MP4 using a sanitized download filename |

Validation accepts multipart fields `indexHtml`, `stylesCss`, and `scriptJs`, plus up to 16 `assets` files. Render accepts multipart text fields `jobId`, `filename`, `quality`, optional `resolution`, and optional `audioTracks` JSON, plus `audioFiles` uploads referenced by their `fileIndex`. Library sounds use their opaque `libraryId`. Use the returned job ID to poll for progress; project filesystem paths are never exposed in API responses. Concurrent HyperFrames CLI work is serialized to keep machine load predictable.

## 🧩 Scene authoring contract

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

## ⚡ GPU detection and encoding

Frameforge reports two related things:

1. **🖥️ Graphics adapter:** Chromium’s WebGL renderer string identifies the adapter drawing the scene. On Windows, Chromium uses D3D11 ANGLE and GPU acceleration flags. Drivers and system GPU selection determine which adapter Chromium uses.
2. **🎞️ Video encoder:** FFmpeg tests `h264_nvenc` and `h264_amf`. The badge lists encoders that pass. For export, Frameforge prefers the encoder matching the detected NVIDIA or AMD adapter, then tries another available hardware encoder, and finally `libx264`.

The GPU badge indicates the WebGL adapter; the encoder badge indicates which FFmpeg hardware encoders are available. The progress message and final render result identify the encoder actually used. Hardware encoding speeds up video compression; it does not replace scene rendering or guarantee that every scene renders faster.

To use a GPU encoder, make sure the installed FFmpeg build includes its encoder and that its driver is installed. A GPU can be visible to WebGL while FFmpeg’s matching encoder is unavailable.

## 🔌 HTTP API

The local Express server exposes a small API used by the studio UI:

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Returns `{ "ok": true }` when the server is running |
| `GET /api/gpu` | Returns availability and probe details for NVIDIA NVENC and AMD AMF |
| `GET /api/render/progress` | Returns the current render status, stage, percentage, frame counts, detected GPU, and encoder when known |
| `GET /api/audio/sfx` | Lists audio files from the configured local SFX folders |
| `GET /api/audio/sfx/:id` | Streams a configured SFX library item for preview |
| `POST /api/render` | Renders a scene, optionally mixes uploaded or library audio tracks, and returns the MP4 URL and output settings |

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

The render endpoint accepts a JSON body with `code`, `aspectRatio`, `quality`, `fps`, and `duration`, or multipart form data with those settings in a `config` JSON field plus optional `audioTracks` descriptors and `audioFiles`. Each descriptor specifies `kind` (`voiceover` or `sfx`), `start`, `trimStart`, `trimEnd`, `gain`, `fadeIn`, and `fadeOut`, plus either a `fileIndex` or a library `libraryId`. The source limit is 1 MB; frame rate must be an integer from 1 to 60, and duration must be from 1 to 60 seconds. Normal UI selections are 24, 30, and 60 FPS. Only one export runs at a time; an overlapping request receives HTTP `429`.

Successful responses include `videoUrl`, `frames`, `width`, `height`, `fps`, and the FFmpeg `encoder` name. Poll `/api/render/progress` while rendering to display progress. Rendered MP4 files are served from `/output/`.

## 🗂️ Project layout

| Path | Description |
| --- | --- |
| `server.js` | Express server, request validation, encoder probing, and render orchestration |
| `render.js` | Playwright frame capture from the deterministic scene preview |
| `public/index.html` | Editor, output controls, preview controls, and render status UI |
| `public/hyperframes.html` | HyperFrames code editors, asset upload, preview, validation, and render controls |
| `public/runner.html` | Sandboxed Three.js runtime and playback/frame-seeking bridge |
| `hyperframes-service.js` | HyperFrames project validation, isolated previews, render jobs, audio mixing, downloads, and cleanup |
| `audio-mixer.js` | Validates track settings and mixes voiceover/SFX with rendered MP4 audio |
| `audio-library.js` | Indexes the bundled CC0 pack and additional configured local sound folders |
| `assets/sfx/VideoEditingSFX - Free Pack/` | CC0 sounds bundled for use by every clone |
| `public/audio-tracks.js` | Shared audio upload, microphone recording, SFX selection, and preview controls |
| `public/voice-studio.html`, `.css`, `.js` | Voice Studio script editor, local voice catalog, authorized voice-profile flow, generation, playback, and downloads |
| `voice-service/` | Optional FastAPI service, provider adapters, session-scoped storage, checked model/voice registry, and tests |
| `.sfx-library.example.json` | Example local folder configuration for the SFX browser |
| `public/render-settings.js` | Supported quality and aspect-ratio dimension calculations |
| `test/integration.test.js` | Browser and MP4 integration checks |
| `test/hyperframes.test.js` | HyperFrames route, project checks, render/download, and safety integration checks |
| `output/` | Generated MP4 files; ignored by Git except for `.gitkeep` |
| `.runtime/voice-storage/`, `.runtime/voice-models/` | Ignored local VO profiles, generated audio, model assets, and staging/rollback data |

## 🧪 Tests

Run the integration suite with:

```powershell
npm test
```

The suite uses Playwright Chromium and FFmpeg. It checks the editor and preview, output dimension settings, render progress, and the resulting MP4. HyperFrames integration checks also use the browser installed by `npx hyperframes browser ensure`. Hardware-specific checks require a machine and FFmpeg build with an active supported GPU adapter/encoder.

## 🛠️ Troubleshooting

### 🖼️ The preview is blank or reports WebGL errors

- Update the graphics driver and restart the app/browser.
- Confirm the detected renderer in the GPU badge. A software renderer can be much slower.
- Close other applications that may be using most of the GPU memory.
- If Chromium cannot use hardware WebGL on the machine, preview and export may still work through its software renderer, but slowly.

### 🧩 A scene fails to load

- Confirm it exports `createScene({ THREE, scene, camera, renderer })`.
- Read the scene error shown below the editor; syntax and runtime errors are reported there.
- Remove bare imports such as `import * as THREE from 'three'`; use the provided `THREE` parameter.
- Keep files below the 1 MB source limit and use browser-supported Canvas/WebGL APIs.

### ⚡ FFmpeg or GPU encoder errors

- If the automatic FFmpeg binary is missing, run `npm ci` again with internet access. For a custom executable, add FFmpeg to `PATH` or set `FFMPEG_PATH`; HyperFrames can also use `HYPERFRAMES_FFMPEG_PATH` and `HYPERFRAMES_FFPROBE_PATH`.
- The `/api/gpu` probe explains why an NVENC or AMF encoder is unavailable.
- Verify that your FFmpeg build includes `h264_nvenc` (NVIDIA) or `h264_amf` (AMD), and install the current GPU driver.
- If hardware encoding fails during the export, Frameforge tries another available encoder and then the CPU encoder. CPU rendering/encoding can take longer, especially at 4K or high frame rates.

### 🐢 The render takes a long time

Render time depends on scene complexity, resolution, duration, and FPS. A 60-second export at 60 FPS captures up to 3,600 frames. Try a lower resolution or frame rate for a faster draft, then increase the settings for the final render.
