# Voice Studio local service

Voice Studio runs inference on this computer through a separate FastAPI process. Standard `npm ci` and `npm start` setup installs the local service and Chatterbox model automatically when Python 3.10–3.12 is available. Model weights are kept in the ignored project `.runtime` directory, never committed to Git. The rest of Frameforge remains usable if Python is absent or voice setup is skipped.

## Install the service

Use Python 3.10–3.12 (3.11 is recommended). `npm ci` normally runs the setup for you. To retry it manually from the project root:

```powershell
python -m venv .runtime/voice-service-venv
.runtime/voice-service-venv/Scripts/python -m pip install --upgrade pip
.runtime/voice-service-venv/Scripts/python -m pip install -r voice-service/requirements.txt
.runtime/voice-service-venv/Scripts/python -m pip install chatterbox-tts huggingface_hub
node scripts/setup-voice.js
```

On macOS/Linux, replace the Python path with `.runtime/voice-service-venv/bin/python`. Set `FRAMEFORGE_SKIP_VOICE_SETUP=1` before `npm ci` if you do not want the approximately 3.2 GB first-run model download. Later run `npm run setup:voice`. Start Frameforge with `npm start`; setup checks for required files, then `server.js` starts the local service on `127.0.0.1:8765`. To run it by itself for troubleshooting:

```powershell
.runtime/voice-service-venv/Scripts/python -m uvicorn app:app --app-dir voice-service --host 127.0.0.1 --port 8765
```

FFmpeg and FFprobe are needed for MP3 export and reference-audio conversion/metadata checks. Frameforge supplies its bundled FFmpeg path to the service when launched through the app. Standalone service use can set `FRAMEFORGE_FFMPEG_PATH` and `FRAMEFORGE_FFPROBE_PATH`.

## Models and providers

The service code is lightweight compared with the inference runtimes. Chatterbox weights are not included in Git; the first-run setup downloads about 3.2 GB into `.runtime/voice-models/chatterbox/active/`. The downloader selects only the files Voice Studio needs and can resume through its local cache. The default usage mode is `commercial`, so F5-TTS is blocked because its official pretrained weights are CC-BY-NC-4.0. Set `FRAMEFORGE_VOICE_USAGE=personal` before starting the app to enable non-commercial models. Chatterbox is MIT, CosyVoice 3 and Kokoro are Apache-2.0; the latter two need separate runtimes and model assets.

The first-run setup obtains the pinned Chatterbox 3.0.0 files from the official `ResembleAI/chatterbox` model repository and checks exact file sizes and SHA-256 values before marking the model ready. Voice cards include direct install actions for Kokoro and CosyVoice; these use fixed official repository IDs and pinned Hub revisions, verify required files against revision metadata, and resume from staging/cache after an interrupted download. Kokoro installs its inference package, compatible English spaCy data, and 54 voice packs covering eight languages (with separate American and British English voices) on demand. CosyVoice downloads its required inference files (about 6.8 GB), while its upstream Python runtime and platform-specific dependencies remain a separate setup. Optional community registry updates use a separate trusted HTTPS source configured as `FRAMEFORGE_VOICE_REGISTRY_URL`; model assets there need versioned metadata, file sizes, checksums, license details, and provider identity. Registry downloads go to staging, are checked before activation, and preserve one rollback version.

Chatterbox runtime is installed by standard setup. Other provider runtime packages remain optional and separate from the base requirements:

- **CosyVoice 3:** install the upstream CosyVoice runtime and model following its official instructions; place weights in the active provider directory.
- **F5-TTS:** install upstream F5-TTS only for non-commercial use; use a compatible checkpoint and honor its CC-BY-NC-4.0 terms.
- **Kokoro:** install a compatible Kokoro runtime and model files for the optional preset-voice provider.

Provider health reports dependencies, model files, license restrictions, and whether the voice can be used. A model is not presented as ready until both the runtime and expected assets are available. GPU use depends on the installed PyTorch build and drivers; CUDA/ROCm GPU inference is detected where exposed by PyTorch, with CPU fallback when supported.

## Local API

The Node server proxies `/api/voice/*` to the loopback-only Python service. The browser sends a random UUID in `X-Voice-Session`; user profiles, reference audio, jobs, and generated files are scoped to that session. This is local per-browser separation, not multi-account authentication, and the service must not be exposed to an untrusted network.

Useful routes include `GET /health`, `GET /providers`, `GET /voices`, `GET /voices/presets`, `POST /voices`, `PATCH/DELETE /voices/{id}`, `POST /script/clean`, `POST /script/export`, `POST /generate`, `POST /generate/segment`, `GET /jobs/{id}`, `GET /audio/{id}`, and `/registry/*`. Interactive API documentation is disabled by default.

Audio uploads are limited to 25 MB and 3–90 seconds, script input to 30,000 characters, and generated jobs are serialized to avoid GPU memory spikes. WAV is the canonical output; MP3 conversion uses FFmpeg. Voice profiles store authorization confirmation and a reference-audio SHA-256 hash. Users can delete profiles and their local source audio from the page.

## Tests

Install the base requirements above, then run:

```powershell
.runtime/voice-service-venv/Scripts/python -m pytest voice-service/tests -q
```

The tests cover deterministic script utilities, provider capabilities and license gates, local API validation/profile ownership, registry checksum/staging/activation/rollback, and session protections. Real speech quality and GPU performance require installing model runtimes/weights and testing on the target hardware.

## Storage and configuration

Runtime data is kept in the ignored `.runtime/` folder by default:

- `.runtime/voice-storage/` — local reference audio, profile metadata, generated audio, and registry voice packs.
- `.runtime/voice-models/` — active and previous model directories.
- `.runtime/voice-service-venv/` — optional Python environment used by the Node server.

Override storage paths with `FRAMEFORGE_VOICE_DATA_DIR` and `FRAMEFORGE_VOICE_MODEL_DIR`. Other settings: `FRAMEFORGE_VOICE_PORT` (default 8765), `FRAMEFORGE_VOICE_USAGE` (`commercial`, `personal`, or `redistribution`), `FRAMEFORGE_VOICE_REGISTRY_URL` (trusted HTTPS registry), `FRAMEFORGE_VOICE_CHECK_INTERVAL_HOURS` (24–720; default 168), and `FRAMEFORGE_VOICE_WARMUP=0` to skip model warmup.

## Privacy and authorized use

Scripts, recordings, profiles, and generated audio are sensitive local files. The app does not send them to a cloud TTS provider. Clone only your own voice or a voice for which you have explicit permission. Avoid exposing the local service port beyond loopback, and remove session files when no longer needed.
