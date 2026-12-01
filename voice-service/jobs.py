from __future__ import annotations

import asyncio
import io
import json
import os
import subprocess
import time
import uuid
from pathlib import Path

import numpy as np
import soundfile as sf

from config import DATA_ROOT, MAX_JOBS_PER_SESSION, MAX_SCRIPT_CHARS
from security import validate_session_id
from storage import session_root

_jobs: dict[str, dict] = {}
_lock = asyncio.Lock()
_generation_limit = asyncio.Semaphore(1)
_provider_pool: list[object] = []
_MAX_AGE_SECONDS = 24 * 60 * 60


def generation_lock():
    """Model install and rollback use this lock so a checkpoint is never swapped mid-inference."""
    return _generation_limit


def configure_provider_pool(providers) -> None:
    global _provider_pool
    _provider_pool = list(providers.values())


def _owned(job_id: str, session_id: str) -> dict | None:
    job = _jobs.get(job_id)
    if job and job["sessionId"] == session_id:
        return job
    return None


async def create_job(session_id: str, segments: list[dict], voice: dict, language: str, speed: float, output_format: str, provider, reference_audio: str | None = None, reference_text: str | None = None) -> dict:
    session_id = validate_session_id(session_id)
    if sum(job["sessionId"] == session_id and job["status"] in ("queued", "running") for job in _jobs.values()) >= MAX_JOBS_PER_SESSION:
        raise ValueError("This session already has the maximum number of queued voice jobs.")
    if not segments or len(segments) > 250:
        raise ValueError("Add between 1 and 250 voice segments.")
    if sum(len(str(segment.get("text", ""))) for segment in segments) > MAX_SCRIPT_CHARS:
        raise ValueError("Script exceeds the 30,000 character limit.")
    job_id = str(uuid.uuid4())
    now = time.time()
    job = {"id": job_id, "sessionId": session_id, "status": "queued", "progress": 0, "stage": "Queued",
           "createdAt": now, "updatedAt": now, "segments": [], "result": None, "error": None,
           "voiceId": voice["id"], "provider": voice["provider"], "modelId": voice.get("modelId"), "outputFormat": output_format}
    _jobs[job_id] = job
    asyncio.create_task(_run_job(job, segments, voice, language, speed, output_format, provider, reference_audio, reference_text))
    _prune()
    return _public_job(job)


def _public_job(job: dict) -> dict:
    return {key: value for key, value in job.items() if key != "sessionId"}


def get_job(job_id: str, session_id: str) -> dict | None:
    try:
        session_id = validate_session_id(session_id)
    except ValueError:
        return None
    job = _owned(job_id, session_id)
    return _public_job(job) if job else None


def get_audio(audio_id: str, session_id: str) -> tuple[Path, str] | None:
    try:
        session_id = validate_session_id(session_id)
        job = _owned(audio_id, session_id)
    except ValueError:
        return None
    if not job or job["status"] != "completed" or not job.get("result"):
        return None
    candidate = session_root(session_id) / "generated" / job["result"]["filename"]
    root = (session_root(session_id) / "generated").resolve()
    if candidate.is_symlink():
        return None
    path = candidate.resolve()
    if path.parent != root or not path.is_file():
        return None
    return path, job["result"].get("mimeType", "audio/wav")


def get_audio_segment(audio_id: str, segment_index: int, session_id: str) -> tuple[Path, str] | None:
    try:
        session_id = validate_session_id(session_id)
        job = _owned(audio_id, session_id)
    except ValueError:
        return None
    if not job or job["status"] != "completed" or not isinstance(segment_index, int) or not 0 <= segment_index < len(job.get("segments", [])):
        return None
    candidate = session_root(session_id) / "generated" / f"{job['id']}_segment_{segment_index}.wav"
    root = (session_root(session_id) / "generated").resolve()
    if candidate.is_symlink():
        return None
    path = candidate.resolve()
    if path.parent != root or not path.is_file():
        return None
    return path, "audio/wav"


def _prune() -> None:
    now = time.time()
    for job_id, job in list(_jobs.items()):
        if now - job["updatedAt"] > _MAX_AGE_SECONDS:
            del _jobs[job_id]


async def _run_job(job: dict, segments: list[dict], voice: dict, language: str, speed: float, output_format: str, provider, reference_audio: str | None, reference_text: str | None) -> None:
    async with _generation_limit:
        job["status"] = "running"
        job["stage"] = "Loading local model"
        job["updatedAt"] = time.time()
        try:
            for other in _provider_pool:
                if other is not provider:
                    await asyncio.to_thread(other.unload)
            await asyncio.to_thread(provider.prepare)
            arrays = []
            segment_meta = []
            segment_bytes = []
            sample_rate = 24000
            cursor = 0.0
            for index, segment in enumerate(segments):
                text = str(segment.get("text", "")).strip()
                if not text:
                    raise ValueError(f"Segment {index + 1} is empty.")
                if len(text) > provider.max_text_length:
                    raise ValueError(f"Segment {index + 1} exceeds {provider.max_text_length} characters for {provider.id}.")
                job["stage"] = f"Generating segment {index + 1} of {len(segments)}"
                wav_bytes, sample_rate = await asyncio.to_thread(provider.generateSegment, text=text, voiceId=voice.get("providerVoiceId", voice["id"]), language=language, speed=1.0, format="wav", referenceAudio=reference_audio, referenceText=reference_text)
                audio, actual_rate = sf.read(io.BytesIO(wav_bytes), dtype="float32")
                if audio.ndim > 1:
                    audio = audio.mean(axis=1)
                if actual_rate != sample_rate:
                    sample_rate = actual_rate
                if speed != 1:
                    import librosa
                    audio = librosa.effects.time_stretch(audio, rate=speed)
                duration = len(audio) / sample_rate
                arrays.append(audio)
                start = cursor
                end = start + duration
                segment_meta.append({"index": index, "text": text, "words": len(text.split()), "durationSeconds": round(duration, 3), "start": round(start, 3), "end": round(end, 3), "audioUrl": None})
                segment_output = io.BytesIO()
                sf.write(segment_output, audio, sample_rate, format="WAV")
                segment_bytes.append(segment_output.getvalue())
                if index < len(segments) - 1:
                    arrays.append(np.zeros(round(sample_rate * 0.35), dtype=np.float32))
                    cursor = end + 0.35
                job["segments"] = segment_meta.copy()
                job["progress"] = round((index + 1) / len(segments) * 90)
                job["updatedAt"] = time.time()
            combined = np.concatenate(arrays)
            out_dir = session_root(job["sessionId"]) / "generated"
            out_dir.mkdir(parents=True, exist_ok=True)
            wav_path = out_dir / f"{job['id']}.wav"
            sf.write(str(wav_path), combined, sample_rate, format="WAV")
            for index, data in enumerate(segment_bytes):
                (out_dir / f"{job['id']}_segment_{index}.wav").write_bytes(data)
            output_path = wav_path
            mime_type = "audio/wav"
            if output_format == "mp3":
                ffmpeg = os.environ.get("FRAMEFORGE_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH")
                if not ffmpeg:
                    raise ValueError("MP3 export needs FFmpeg. WAV is available without it.")
                mp3_path = out_dir / f"{job['id']}.mp3"
                await asyncio.to_thread(subprocess.run, [ffmpeg, "-nostdin", "-v", "error", "-y", "-i", str(wav_path), "-codec:a", "libmp3lame", "-q:a", "2", str(mp3_path)], capture_output=True, timeout=180, check=True)
                output_path, mime_type = mp3_path, "audio/mpeg"
            duration = len(combined) / sample_rate
            session_param = f"?sessionId={job['sessionId']}"
            job["result"] = {"audioUrl": f"/api/voice/audio/{job['id']}{session_param}", "filename": output_path.name, "mimeType": mime_type,
                              "sampleRate": sample_rate, "durationSeconds": round(duration, 3), "format": output_format,
                              "segmentCount": len(segments)}
            for index, item in enumerate(job["segments"]):
                item["audioUrl"] = f"/api/voice/audio/{job['id']}/segments/{index}{session_param}"
            job["status"], job["progress"], job["stage"] = "completed", 100, "Voiceover ready"
        except Exception as exc:
            job["status"], job["stage"], job["error"] = "failed", "Generation failed", str(exc)[:500]
        finally:
            job["updatedAt"] = time.time()
