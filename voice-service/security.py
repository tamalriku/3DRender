from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import uuid
from pathlib import Path

from config import MAX_AUDIO_SECONDS, MAX_UPLOAD_BYTES, MIN_AUDIO_SECONDS

SESSION_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[4-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
AUDIO_SIGNATURES = {
    ".wav": lambda b: b[:4] == b"RIFF" and b[8:12] == b"WAVE",
    ".mp3": lambda b: b[:3] == b"ID3" or (len(b) > 1 and b[0] == 0xFF and b[1] & 0xE0 == 0xE0),
    ".flac": lambda b: b[:4] == b"fLaC",
    ".ogg": lambda b: b[:4] == b"OggS",
    ".m4a": lambda b: len(b) > 12 and b[4:8] == b"ftyp",
    ".mp4": lambda b: len(b) > 12 and b[4:8] == b"ftyp",
}


def validate_session_id(value: str) -> str:
    if not value or not SESSION_RE.fullmatch(value):
        raise ValueError("A valid local session is required.")
    return str(uuid.UUID(value))


def validate_audio_file(data: bytes, filename: str, ffprobe_path: str = "") -> dict:
    suffix = Path(filename).suffix.lower()
    if suffix not in AUDIO_SIGNATURES:
        raise ValueError("Use WAV, MP3, M4A, FLAC, or OGG audio.")
    if not data or len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("Reference audio must be non-empty and no larger than 25 MB.")
    if not AUDIO_SIGNATURES[suffix](data[:16]):
        raise ValueError("The file contents do not match a supported audio format.")
    info = {"format": suffix[1:], "size": len(data), "sampleRate": None, "channels": None, "duration": None}
    byte_rate = None
    if suffix == ".wav":
        if len(data) < 44:
            raise ValueError("The WAV recording is too short or incomplete.")
        # Parse the format chunk; do not assume the extension is sufficient.
        cursor = 12
        while cursor + 8 <= len(data):
            chunk_id = data[cursor:cursor + 4]
            chunk_size = int.from_bytes(data[cursor + 4:cursor + 8], "little")
            if chunk_id == b"fmt " and chunk_size >= 16 and cursor + 24 <= len(data):
                info["channels"] = int.from_bytes(data[cursor + 10:cursor + 12], "little")
                info["sampleRate"] = int.from_bytes(data[cursor + 12:cursor + 16], "little")
                byte_rate = int.from_bytes(data[cursor + 16:cursor + 20], "little")
            if chunk_id == b"data":
                data_size = min(chunk_size, len(data) - cursor - 8)
                if info["sampleRate"] and info["channels"]:
                    info["duration"] = data_size / byte_rate if byte_rate else None
                break
            cursor += 8 + chunk_size + (chunk_size % 2)
    if ffprobe_path:
        import tempfile
        with tempfile.TemporaryDirectory(prefix="frameforge-voice-check-") as temp:
            path = Path(temp) / f"sample{suffix}"
            path.write_bytes(data)
            try:
                result = subprocess.run([ffprobe_path, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels:format=duration", "-of", "json", str(path)], capture_output=True, text=True, timeout=12, check=True)
                import json
                payload = json.loads(result.stdout)
                stream = (payload.get("streams") or [{}])[0]
                info["sampleRate"] = int(stream.get("sample_rate") or 0) or info["sampleRate"]
                info["channels"] = int(stream.get("channels") or 0) or info["channels"]
                info["duration"] = float((payload.get("format") or {}).get("duration") or 0) or info["duration"]
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
    if info["duration"] is None:
        if suffix != ".wav":
            raise ValueError("Could not read the recording metadata. Install FFmpeg/FFprobe and try again.")
        raise ValueError("Could not read WAV duration metadata.")
    if info["duration"] < MIN_AUDIO_SECONDS:
        raise ValueError(f"Reference audio must be at least {MIN_AUDIO_SECONDS} seconds long.")
    if info["duration"] > MAX_AUDIO_SECONDS:
        raise ValueError(f"Reference audio must be no longer than {MAX_AUDIO_SECONDS} seconds.")
    if info["channels"] and info["channels"] > 2:
        raise ValueError("Use mono or stereo reference audio.")
    info["sha256"] = hashlib.sha256(data).hexdigest()
    return info


def convert_to_wav(source: Path, destination: Path, ffmpeg_path: str) -> None:
    if not ffmpeg_path:
        raise ValueError("FFmpeg is required to convert this reference recording to WAV.")
    subprocess.run([ffmpeg_path, "-nostdin", "-v", "error", "-y", "-i", str(source), "-ac", "1", "-ar", "24000", str(destination)], capture_output=True, timeout=60, check=True)
