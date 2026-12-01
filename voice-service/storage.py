from __future__ import annotations

import json
import os
import shutil
import uuid
from pathlib import Path

from config import DATA_ROOT
from security import validate_session_id


def session_root(session_id: str) -> Path:
    session_id = validate_session_id(session_id)
    root = (DATA_ROOT / session_id).resolve()
    if root.parent != DATA_ROOT.resolve():
        raise ValueError("Invalid local session.")
    return root


def safe_id(value: str) -> str:
    try:
        return str(uuid.UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid resource ID.") from None


def profile_dir(session_id: str, voice_id: str, create: bool = False) -> Path:
    base = session_root(session_id) / "voices"
    path = (base / safe_id(voice_id)).resolve()
    if path.parent != base.resolve():
        raise ValueError("Invalid voice profile.")
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def save_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def load_profiles(session_id: str) -> list[dict]:
    root = session_root(session_id) / "voices"
    if not root.is_dir():
        return []
    result = []
    for directory in root.iterdir():
        if not directory.is_dir() or directory.is_symlink():
            continue
        metadata = directory / "metadata.json"
        try:
            item = json.loads(metadata.read_text(encoding="utf-8"))
            if item.get("id") == directory.name and (directory / "reference.wav").is_file():
                item["kind"] = "user"
                result.append(item)
        except (OSError, json.JSONDecodeError):
            continue
    return result


def delete_profile(session_id: str, voice_id: str) -> None:
    path = profile_dir(session_id, voice_id)
    if path.is_symlink():
        raise ValueError("Invalid voice profile location.")
    shutil.rmtree(path, ignore_errors=False)
