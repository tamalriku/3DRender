from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from config import DATA_ROOT, MAX_SCRIPT_CHARS, MODEL_ROOT, REGISTRY_SOURCE, USAGE_MODE
from jobs import configure_provider_pool, create_job, generation_lock, get_audio, get_job
from model_installer import BUILTIN_MODELS, install_builtin_model, model_downloaded_bytes
from providers.chatterbox import ChatterboxProvider
from providers.cosyvoice import CosyVoiceProvider
from providers.f5_tts import F5TTSProvider
from providers.kokoro import KokoroProvider
from registry.updater import check_updates, cleanup_stale_staging, install_assets, install_voice_pack, load_registry, registry_status, rollback
from script_tools import clean_script, script_stats, segment_script, to_srt
from security import convert_to_wav, validate_audio_file, validate_session_id
from storage import delete_profile, load_profiles, profile_dir, save_json, session_root

app = FastAPI(title="Frameforge Voice Studio", version="1.0.0", docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=["http://127.0.0.1:3000", "http://localhost:3000"], allow_methods=["GET", "POST", "DELETE"], allow_headers=["Content-Type", "X-Voice-Session"])
TERMS_VERSION = "voice-consent-1"
PROVIDERS = {
    "chatterbox": ChatterboxProvider(MODEL_ROOT / "chatterbox" / "active", USAGE_MODE),
    "cosyvoice": CosyVoiceProvider(MODEL_ROOT / "cosyvoice" / "active", USAGE_MODE),
    "f5-tts": F5TTSProvider(MODEL_ROOT / "f5-tts" / "active", USAGE_MODE),
    "kokoro": KokoroProvider(MODEL_ROOT / "kokoro" / "active", USAGE_MODE),
}
configure_provider_pool(PROVIDERS)
_model_install_jobs: dict[str, dict] = {}
_active_model_install: dict[str, str] = {}


def _session(value: str | None) -> str:
    try:
        return validate_session_id(value or "")
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _provider(name: str):
    provider = PROVIDERS.get(name)
    if not provider:
        raise HTTPException(400, "Select a supported local voice provider.")
    health = provider.health()
    if not health.get("available"):
        raise HTTPException(503, health.get("message") or "This voice model is not installed yet.")
    if provider.license_type == "non-commercial" and USAGE_MODE != "personal":
        raise HTTPException(403, "This model is available only in personal/non-commercial mode.")
    return provider


def _catalog(session_id: str) -> tuple[list[dict], list[dict]]:
    presets = []
    for provider in PROVIDERS.values():
        for voice in provider.listVoices():
            voice["kind"] = "preset"
            voice["commercialUse"] = provider.license_type != "non-commercial"
            voice["sampleAudioUrl"] = f"/api/voice/voices/{voice['id']}/sample"
            voice["sampleAvailable"] = bool(voice.get("available"))
            presets.append(voice)
    installed_packs = DATA_ROOT / "registry" / "voices"
    if installed_packs.is_dir():
        for directory in installed_packs.iterdir():
            if not directory.is_dir() or directory.is_symlink():
                continue
            try:
                voice = json.loads((directory / "metadata.json").read_text(encoding="utf-8"))
                provider = PROVIDERS.get(voice.get("provider"))
                sample = directory / "sample.wav"
                license_path = directory / "license.txt"
                voice.update({"kind": "community", "available": bool(provider and provider.health().get("available") and sample.is_file() and license_path.is_file()),
                              "sampleAvailable": sample.is_file(), "sampleAudioUrl": f"/api/voice/voices/{voice.get('id')}/sample",
                              "commercialUse": voice.get("licenseType") != "non-commercial"})
                presets.append(voice)
            except (OSError, json.JSONDecodeError):
                continue
    user_voices = load_profiles(session_id)
    return presets, user_voices


@app.get("/health")
async def health():
    device = {"type": "cpu", "name": "CPU", "vramBytes": None, "ramBytes": None}
    try:
        import psutil
        device["ramBytes"] = psutil.virtual_memory().total
    except ImportError:
        pass
    try:
        import torch
        if torch.cuda.is_available():
            device = {"type": "gpu", "name": torch.cuda.get_device_name(0), "backend": "CUDA/ROCm", "vramBytes": torch.cuda.get_device_properties(0).total_memory}
        elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            device = {"type": "gpu", "name": "Apple Metal", "backend": "MPS", "vramBytes": None}
    except ImportError:
        pass
    return {"ok": True, "service": "local", "usageMode": USAGE_MODE, "device": device,
            "providers": [provider.health() for provider in PROVIDERS.values()],
            "models": registry_status()["models"], "timestamp": datetime.now(timezone.utc).isoformat()}


@app.get("/providers")
async def provider_capabilities(x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    return {"providers": [{**provider.capabilities(), **provider.health()} for provider in PROVIDERS.values()]}


def _public_install_job(job: dict) -> dict:
    result = {key: value for key, value in job.items() if key != "sessionId"}
    if result["status"] == "running":
        downloaded = model_downloaded_bytes(result["provider"])
        total = int(result.get("totalBytes") or BUILTIN_MODELS[result["provider"]]["estimatedBytes"])
        result["downloadedBytes"] = downloaded
        result["totalBytes"] = total
        if total:
            result["progress"] = max(result["progress"], min(88, 5 + int(downloaded * 83 / total)))
    return result


@app.post("/models/install")
async def start_model_install(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    session_id = _session(x_voice_session)
    provider_id = str(payload.get("provider", ""))
    if provider_id not in BUILTIN_MODELS:
        raise HTTPException(400, "Choose a built-in model with a supported downloader.")
    existing_id = _active_model_install.get(provider_id)
    if existing_id and _model_install_jobs.get(existing_id, {}).get("status") == "running":
        existing = _model_install_jobs[existing_id]
        if existing["sessionId"] != session_id:
            raise HTTPException(409, "This model is already downloading in another local browser session.")
        return _public_install_job(existing)
    job_id = str(uuid.uuid4())
    job = {"id": job_id, "provider": provider_id, "sessionId": session_id, "status": "running",
           "progress": 1, "stage": "Starting model download", "error": None, "result": None,
           "createdAt": time.time(), "totalBytes": BUILTIN_MODELS[provider_id]["estimatedBytes"]}
    _model_install_jobs[job_id] = job
    _active_model_install[provider_id] = job_id
    asyncio.create_task(_run_model_install(job))
    return _public_install_job(job)


async def _run_model_install(job: dict) -> None:
    provider_id = job["provider"]
    try:
        def update_progress(update: dict) -> None:
            job.update(update)
            job["status"] = "running"

        async with generation_lock():
            result = await asyncio.to_thread(install_builtin_model, provider_id, update_progress)
        provider = PROVIDERS[provider_id]
        if hasattr(provider, "_model"):
            provider._model = None
        if hasattr(provider, "_pipeline"):
            provider._pipeline = None
        if provider_id == "kokoro":
            provider._model = None
        job.update({"status": "completed", "progress": 100, "stage": "Model installation complete", "result": result})
    except Exception as exc:
        job.update({"status": "failed", "stage": "Model installation failed", "error": str(exc)[:500]})
    finally:
        if _active_model_install.get(provider_id) == job["id"]:
            _active_model_install.pop(provider_id, None)


@app.get("/models/install/{job_id}")
async def model_install_status(job_id: str, x_voice_session: Annotated[str | None, Header()] = None):
    job = _model_install_jobs.get(job_id)
    session_id = _session(x_voice_session)
    if not job or job["sessionId"] != session_id:
        raise HTTPException(404, "Model installation job was not found in this browser session.")
    return _public_install_job(job)


@app.get("/voices")
async def list_available_voices(x_voice_session: Annotated[str | None, Header()] = None):
    session_id = _session(x_voice_session)
    presets, user = _catalog(session_id)
    return {"voices": [v for v in presets if v["available"]] + [v for v in user if PROVIDERS.get(v["provider"]) and PROVIDERS[v["provider"]].health().get("available")], "count": sum(v["available"] for v in presets) + len(user)}


@app.get("/voices/presets")
async def list_presets(x_voice_session: Annotated[str | None, Header()] = None):
    presets, _ = _catalog(_session(x_voice_session))
    return {"voices": [voice for voice in presets if voice.get("kind") == "preset"],
            "community": [voice for voice in presets if voice.get("kind") == "community"],
            "sections": ["Built-in preset voices", "My cloned voices", "Community voices", "Experimental voices"]}


@app.get("/voices/{voice_id}")
async def get_voice(voice_id: str, x_voice_session: Annotated[str | None, Header()] = None):
    session_id = _session(x_voice_session)
    for provider in PROVIDERS.values():
        for voice in provider.listVoices():
            if voice["id"] == voice_id:
                voice["kind"] = "preset"
                voice["sampleAudioUrl"] = f"/api/voice/voices/{voice_id}/sample"
                voice["sampleAvailable"] = bool(voice.get("available"))
                return voice
    for voice in load_profiles(session_id):
        if voice["id"] == voice_id:
            return voice
    for voice in _catalog(session_id)[0]:
        if voice["kind"] == "community" and voice["id"] == voice_id:
            return voice
    raise HTTPException(404, "Voice was not found in this local session.")


@app.get("/voices/{voice_id}/sample")
async def get_voice_sample(voice_id: str, x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    pack_root = (DATA_ROOT / "registry" / "voices").resolve()
    candidate_raw = pack_root / voice_id / "sample.wav"
    candidate = candidate_raw.resolve()
    if not (pack_root / voice_id).is_symlink() and candidate.parent.parent == pack_root and candidate.is_file() and not candidate_raw.is_symlink():
        return FileResponse(candidate, media_type="audio/wav", headers={"Cache-Control": "private, max-age=3600"})
    match = next((voice for provider in PROVIDERS.values() for voice in provider.listVoices() if voice["id"] == voice_id and voice.get("available")), None)
    if not match:
        raise HTTPException(404, "No local sample recording is available for this voice.")
    provider = PROVIDERS[match["provider"]]
    sample_path = DATA_ROOT / "samples" / f"{provider.id}-{voice_id}.wav"
    if not sample_path.is_file():
        async with generation_lock():
            if not sample_path.is_file():
                try:
                    audio_bytes, _ = await asyncio.to_thread(provider.generateSpeech, text="Welcome to Frameforge. Turn your words into a clear, natural voiceover.", voiceId=voice_id, language="en", speed=1.0, format="wav")
                    sample_path.parent.mkdir(parents=True, exist_ok=True)
                    sample_path.write_bytes(audio_bytes)
                except Exception as exc:
                    raise HTTPException(503, "The local voice sample could not be generated.") from exc
    return FileResponse(sample_path, media_type="audio/wav", headers={"Cache-Control": "private, max-age=3600"})


@app.post("/voices")
async def create_voice_profile(
    x_voice_session: Annotated[str | None, Header()] = None,
    file: UploadFile = File(...),
    name: str = Form(...),
    description: str = Form(""),
    tags: str = Form(""),
    provider_name: str = Form("chatterbox", alias="provider"),
    reference_text: str = Form("", alias="referenceText"),
    owns_voice: bool = Form(False, alias="ownsVoice"),
    understands_rights: bool = Form(False, alias="understandsRights"),
):
    session_id = _session(x_voice_session)
    if not owns_voice or not understands_rights:
        raise HTTPException(400, "Confirm both voice authorization statements before creating a profile.")
    provider = _provider(provider_name)
    if not provider.supports_cloning:
        raise HTTPException(400, "Select a voice-cloning provider to create a profile.")
    name = " ".join(name.split())[:80]
    if not name:
        raise HTTPException(400, "Give this voice profile a name.")
    data = await file.read(25 * 1024 * 1024 + 1)
    ffprobe = os.environ.get("FRAMEFORGE_FFPROBE_PATH", os.environ.get("FFPROBE_PATH", ""))
    try:
        audio_info = validate_audio_file(data, file.filename or "reference.wav", ffprobe)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    voice_id = str(uuid.uuid4())
    directory = profile_dir(session_id, voice_id, create=True)
    extension = Path(file.filename or "reference.wav").suffix.lower()
    upload_path = directory / f"upload{extension}"
    normalized_path = directory / "reference.wav"
    upload_path.write_bytes(data)
    ffmpeg = os.environ.get("FRAMEFORGE_FFMPEG_PATH", os.environ.get("FFMPEG_PATH", ""))
    try:
        convert_to_wav(upload_path, normalized_path, ffmpeg)
    except Exception as exc:
        shutil.rmtree(directory, ignore_errors=True)
        raise HTTPException(400, "Could not normalize the reference recording. Check FFmpeg and the audio format.") from exc
    upload_path.unlink(missing_ok=True)
    provider.createVoiceProfile(str(normalized_path), {"voiceId": voice_id})
    profile = {"id": voice_id, "name": name, "description": description.strip()[:500],
               "tags": [tag.strip()[:40] for tag in tags.split(",") if tag.strip()][:20],
               "provider": provider.id, "modelId": provider.model_id, "kind": "user",
               "languages": list(provider.languages), "license": "User supplied reference; usage depends on user's rights",
               "commercialUse": None, "qualityTier": "premium", "supportsCloning": True,
               "available": True, "audio": {key: audio_info[key] for key in ("format", "size", "sampleRate", "channels", "duration", "sha256")},
               "consent": {"uploaderId": session_id, "timestamp": datetime.now(timezone.utc).isoformat(),
                           "authorizationConfirmed": True, "rightsNoticeAccepted": True,
                           "acceptedTermsVersion": TERMS_VERSION, "provider": provider.id,
                           "referenceAudioSha256": audio_info["sha256"]},
               "referenceText": reference_text[:2000]}
    save_json(directory / "metadata.json", profile)
    return {"voice": {key: value for key, value in profile.items() if key not in ("consent", "referenceText", "audio")}, "audio": {key: audio_info[key] for key in ("format", "size", "sampleRate", "channels", "duration")}}


@app.delete("/voices/{voice_id}")
async def delete_voice_profile(voice_id: str, x_voice_session: Annotated[str | None, Header()] = None):
    session_id = _session(x_voice_session)
    if not any(voice["id"] == voice_id for voice in load_profiles(session_id)):
        raise HTTPException(404, "Voice profile was not found in this local session.")
    delete_profile(session_id, voice_id)
    return {"deleted": True}


@app.patch("/voices/{voice_id}")
async def update_voice_profile(voice_id: str, payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    session_id = _session(x_voice_session)
    existing = next((voice for voice in load_profiles(session_id) if voice["id"] == voice_id), None)
    if not existing:
        raise HTTPException(404, "Voice profile was not found in this local session.")
    if "name" in payload:
        name = " ".join(str(payload["name"]).split())[:80]
        if not name:
            raise HTTPException(400, "Give this voice profile a name.")
        existing["name"] = name
    if "description" in payload:
        existing["description"] = str(payload["description"]).strip()[:500]
    if "tags" in payload:
        tags = payload["tags"]
        if not isinstance(tags, list):
            raise HTTPException(400, "Voice profile tags must be a list.")
        existing["tags"] = [" ".join(str(tag).split())[:40] for tag in tags if str(tag).strip()][:20]
    existing["updatedAt"] = datetime.now(timezone.utc).isoformat()
    save_json(profile_dir(session_id, voice_id) / "metadata.json", existing)
    return {key: value for key, value in existing.items() if key not in ("consent", "referenceText", "audio")}


def _resolve_voice(session_id: str, voice_id: str) -> tuple[dict, object, str | None, str | None]:
    for provider in PROVIDERS.values():
        for voice in provider.listVoices():
            if voice["id"] == voice_id:
                if not provider.health().get("available"):
                    raise HTTPException(503, "Install this provider's model before generating speech.")
                return voice, provider, None, None
    for voice in load_profiles(session_id):
        if voice["id"] == voice_id:
            provider = _provider(voice["provider"])
            return voice, provider, str(profile_dir(session_id, voice_id) / "reference.wav"), voice.get("referenceText")
    pack_root = (DATA_ROOT / "registry" / "voices").resolve()
    for directory in pack_root.iterdir() if pack_root.is_dir() else []:
        if directory.is_symlink():
            continue
        try:
            voice = json.loads((directory / "metadata.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if voice.get("id") == voice_id:
            if voice.get("licenseType") == "non-commercial" and USAGE_MODE != "personal":
                raise HTTPException(403, "This community voice is available only in personal/non-commercial mode.")
            provider = _provider(str(voice.get("provider", "")))
            voice["providerVoiceId"] = voice.get("providerVoiceId", voice_id)
            return voice, provider, None, None
    raise HTTPException(404, "Voice was not found in this local session.")


async def _start_generation(session_id: str, payload: dict, single_segment: bool = False):
    voice_id = str(payload.get("voiceId", ""))
    voice, provider, reference, reference_text = _resolve_voice(session_id, voice_id)
    language = str(payload.get("language", "en"))
    if language not in provider.languages:
        raise HTTPException(400, "The selected voice does not support this language.")
    try:
        speed = float(payload.get("speed", 1))
    except (TypeError, ValueError):
        raise HTTPException(400, "Speed must be between 0.5 and 2.0.") from None
    if not 0.5 <= speed <= 2.0:
        raise HTTPException(400, "Speed must be between 0.5 and 2.0.")
    output_format = str(payload.get("format", "wav")).lower()
    if output_format not in ("wav", "mp3"):
        raise HTTPException(400, "Choose WAV or MP3 output.")
    segments = payload.get("segments")
    if single_segment:
        segments = [{"text": payload.get("text", "")}]
    if not segments:
        text = clean_script(payload.get("text", ""))
        segments = segment_script(text)
    try:
        job = await create_job(session_id, segments, voice, language, speed, output_format, provider, reference, reference_text)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return job


@app.post("/generate")
async def generate(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    return await _start_generation(_session(x_voice_session), payload)


@app.post("/generate/segment")
async def generate_segment(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    return await _start_generation(_session(x_voice_session), payload, True)


@app.get("/jobs/{job_id}")
async def job_status(job_id: str, x_voice_session: Annotated[str | None, Header()] = None):
    job = get_job(job_id, _session(x_voice_session))
    if not job:
        raise HTTPException(404, "Voice generation job was not found in this local session.")
    return job


@app.get("/audio/{audio_id}")
async def audio(audio_id: str, x_voice_session: Annotated[str | None, Header()] = None, session_id: Annotated[str | None, Query(alias="sessionId")] = None):
    result = get_audio(audio_id, _session(x_voice_session or session_id))
    if not result:
        raise HTTPException(404, "Generated audio was not found in this local session.")
    path, media_type = result
    return FileResponse(path, media_type=media_type, filename=path.name, headers={"Cache-Control": "no-store"})


@app.get("/audio/{audio_id}/segments/{segment_index}")
async def audio_segment(audio_id: str, segment_index: int, x_voice_session: Annotated[str | None, Header()] = None, session_id: Annotated[str | None, Query(alias="sessionId")] = None):
    from jobs import get_audio_segment
    result = get_audio_segment(audio_id, segment_index, _session(x_voice_session or session_id))
    if not result:
        raise HTTPException(404, "Generated segment audio was not found in this local session.")
    path, media_type = result
    return FileResponse(path, media_type=media_type, filename=f"voiceover-segment-{segment_index + 1}.wav", headers={"Cache-Control": "no-store"})


@app.post("/script/clean")
async def script_clean(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    try:
        clean = clean_script(payload.get("text", ""))
        return {"text": clean, "stats": script_stats(clean), "segments": segment_script(clean, int(payload.get("wordsPerMinute", 145)), int(payload.get("maxSegmentChars", 900)))}
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/script/export")
async def script_export(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    try:
        text = clean_script(payload.get("text", ""))
        segments = payload.get("segments") or segment_script(text)
        format_name = str(payload.get("format", "txt")).lower()
        if format_name == "txt":
            content, media, suffix = text, "text/plain; charset=utf-8", "txt"
        elif format_name == "json":
            content, media, suffix = json.dumps({"text": text, "segments": segments}, ensure_ascii=False, indent=2), "application/json", "json"
        elif format_name == "srt":
            content, media, suffix = to_srt(segments), "application/x-subrip; charset=utf-8", "srt"
        else:
            raise ValueError("Choose TXT, JSON, or SRT export.")
        root = session_root(_session(x_voice_session)) / "generated"
        root.mkdir(parents=True, exist_ok=True)
        filename = f"vo-script-{uuid.uuid4()}.{suffix}"
        path = root / filename
        path.write_text(content, encoding="utf-8")
        return FileResponse(path, media_type=media, filename=f"voiceover-script.{suffix}", background=None)
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/registry/updates")
async def updates(x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    try:
        result = await asyncio.to_thread(check_updates)
        _save_update_check(result)
        return result
    except Exception as exc:
        raise HTTPException(502, f"Could not check the configured voice registry: {str(exc)[:250]}") from exc


@app.post("/registry/update")
async def registry_update(payload: dict, x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    voice_pack_id = str(payload.get("voicePackId", ""))
    if voice_pack_id:
        try:
            from registry.updater import _fetch_json
            source = REGISTRY_SOURCE or load_registry().get("updateSource")
            if not source:
                raise ValueError("Set FRAMEFORGE_VOICE_REGISTRY_URL to a trusted registry first.")
            remote = await asyncio.to_thread(_fetch_json, source)
            voice = next((item for item in remote.get("voices", []) if item.get("id") == voice_pack_id and item.get("version") == payload.get("version")), None)
            if not voice:
                raise ValueError("That voice pack is not listed in the configured registry.")
            if voice.get("licenseType") == "non-commercial" and USAGE_MODE != "personal":
                raise PermissionError("This voice pack is available only in personal/non-commercial mode.")
            async with generation_lock():
                return await asyncio.to_thread(install_voice_pack, voice)
        except PermissionError as exc:
            raise HTTPException(403, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(400, str(exc)[:500]) from exc
    provider = str(payload.get("provider", ""))
    version = str(payload.get("version", ""))
    if not PROVIDERS.get(provider):
        raise HTTPException(400, "Unsupported voice provider.")
    # Resolve update metadata only from the configured HTTPS registry, never from client-supplied URLs.
    try:
        from registry.updater import _fetch_json
        source = REGISTRY_SOURCE or load_registry().get("updateSource")
        if not source:
            raise ValueError("Set FRAMEFORGE_VOICE_REGISTRY_URL to a trusted registry first.")
        remote = await asyncio.to_thread(_fetch_json, source)
        model = next((item for item in remote.get("models", []) if item.get("provider") == provider and item.get("version") == version), None)
        if not model:
            raise ValueError("That model version is not listed in the configured registry.")
        if model.get("license") != PROVIDERS[provider].license:
            raise ValueError("The model license changed. Review its license before installing it.")
        async with generation_lock():
            result = await asyncio.to_thread(install_assets, provider, version, model.get("assets", []), model)
            if hasattr(PROVIDERS[provider], "_model"):
                PROVIDERS[provider]._model = None
        return result
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, str(exc)[:500]) from exc


@app.post("/registry/rollback/{provider}")
async def registry_rollback(provider: str, x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    try:
        if provider not in PROVIDERS:
            raise ValueError("Unsupported voice provider.")
        async with generation_lock():
            result = await asyncio.to_thread(rollback, provider)
            if hasattr(PROVIDERS[provider], "_model"):
                PROVIDERS[provider]._model = None
            return result
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/registry/status")
async def registry(x_voice_session: Annotated[str | None, Header()] = None):
    _session(x_voice_session)
    status = registry_status()
    try:
        status["lastUpdateCheck"] = json.loads((DATA_ROOT / "registry" / "last-update-check.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        status["lastUpdateCheck"] = None
    return status


def _save_update_check(result: dict) -> None:
    path = DATA_ROOT / "registry" / "last-update-check.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps({**result, "checkedAt": datetime.now(timezone.utc).isoformat()}, indent=2), encoding="utf-8")
    os.replace(temp, path)


async def _periodic_update_checks() -> None:
    hours = max(24, min(720, int(os.environ.get("FRAMEFORGE_VOICE_CHECK_INTERVAL_HOURS", "168"))))
    while True:
        try:
            source = REGISTRY_SOURCE or load_registry().get("updateSource")
            if source:
                result = await asyncio.to_thread(check_updates, source)
                _save_update_check(result)
        except Exception as exc:
            _save_update_check({"available": False, "configured": True, "error": str(exc)[:250]})
        await asyncio.sleep(hours * 3600)


@app.on_event("startup")
async def cleanup_voice_storage():
    await asyncio.to_thread(cleanup_stale_staging)
    asyncio.create_task(_periodic_update_checks())
    if os.environ.get("FRAMEFORGE_VOICE_WARMUP", "1") != "0" and PROVIDERS["chatterbox"].health().get("available"):
        try:
            await asyncio.to_thread(PROVIDERS["chatterbox"]._load)
        except Exception:
            pass
