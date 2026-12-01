from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT.parent
DATA_ROOT = Path(os.environ.get("FRAMEFORGE_VOICE_DATA_DIR", PROJECT_ROOT / ".runtime" / "voice-storage")).expanduser().resolve()
MODEL_ROOT = Path(os.environ.get("FRAMEFORGE_VOICE_MODEL_DIR", PROJECT_ROOT / ".runtime" / "voice-models")).expanduser().resolve()
USAGE_MODE = os.environ.get("FRAMEFORGE_VOICE_USAGE", "commercial").strip().lower()
if USAGE_MODE not in {"commercial", "personal", "redistribution"}:
    USAGE_MODE = "commercial"
REGISTRY_SOURCE = os.environ.get("FRAMEFORGE_VOICE_REGISTRY_URL", "").strip()
REGISTRY_PATH = ROOT / "registry" / "registry.json"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_AUDIO_SECONDS = 90
MIN_AUDIO_SECONDS = 3
MAX_SCRIPT_CHARS = 30_000
MAX_SEGMENT_CHARS = 900
MAX_JOBS_PER_SESSION = 4
MAX_CONCURRENT_GENERATIONS = 1
