from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from config import DATA_ROOT, MODEL_ROOT, REGISTRY_PATH, REGISTRY_SOURCE

SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
ALLOWED_ASSET_SUFFIXES = {".safetensors", ".onnx", ".json", ".txt", ".yaml", ".yml", ".model", ".wav", ".bin", ".pt", ".pth"}
MAX_ASSET_BYTES = 15 * 1024 * 1024 * 1024


def load_registry() -> dict:
    try:
        value = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
        if value.get("schemaVersion") != 1:
            raise ValueError("Unsupported voice registry schema.")
        return value
    except FileNotFoundError:
        return {"schemaVersion": 1, "registryVersion": "1.0.0", "models": [], "voices": []}


def _https_url(value: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Voice/model update downloads must use HTTPS.")
    return value


def _fetch_json(url: str) -> dict:
    request = urllib.request.Request(_https_url(url), headers={"User-Agent": "Frameforge-VoiceStudio/1.0", "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = response.read(2_000_000)
    data = json.loads(payload.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("The update source returned an invalid registry.")
    return data


def check_updates(source: str | None = None) -> dict:
    current = load_registry()
    source = (source or REGISTRY_SOURCE or current.get("updateSource") or "").strip()
    if not source:
        return {"available": False, "configured": False, "message": "Set FRAMEFORGE_VOICE_REGISTRY_URL to a trusted HTTPS registry source to check for voice/model updates.", "models": [], "voices": []}
    remote = _fetch_json(source)
    if remote.get("schemaVersion") != 1 or not SEMVER.fullmatch(str(remote.get("registryVersion", ""))):
        raise ValueError("The update source registry version or schema is invalid.")
    local_models = {(m.get("provider"), m.get("modelId")): m for m in current.get("models", [])}
    updates = []
    for model in remote.get("models", []):
        if not isinstance(model, dict) or not SEMVER.fullmatch(str(model.get("version", ""))):
            raise ValueError("The update source contains an invalid model version.")
        old = local_models.get((model.get("provider"), model.get("modelId")))
        not_installed = not (MODEL_ROOT / str(model.get("provider", "")) / "active").is_dir()
        if not old or not_installed or old.get("version") != model.get("version"):
            updates.append({**model, "installedVersion": old.get("version") if old else None,
                            "licenseChanged": bool(old and old.get("license") != model.get("license")),
                            "license": model.get("license"), "hardware": model.get("hardware", {}),
                            "estimatedDownloadGb": model.get("estimatedDownloadGb")})
    voices_root = DATA_ROOT / "registry" / "voices"
    local_voice_versions = {}
    if voices_root.is_dir():
        for directory in voices_root.iterdir():
            try:
                item = json.loads((directory / "metadata.json").read_text(encoding="utf-8"))
                local_voice_versions[item.get("id")] = item.get("version")
            except (OSError, json.JSONDecodeError):
                continue
    voices = []
    for voice in remote.get("voices", []):
        if not isinstance(voice, dict) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,60}", str(voice.get("id", ""))) or not SEMVER.fullmatch(str(voice.get("version", ""))):
            raise ValueError("The update source contains an invalid voice pack.")
        old_version = local_voice_versions.get(voice["id"])
        if old_version != voice["version"]:
            voices.append({**voice, "installedVersion": old_version, "licenseChanged": bool(old_version and voice.get("licenseChanged"))})
    return {"available": bool(updates or voices), "configured": True, "registryVersion": remote["registryVersion"],
            "changelog": remote.get("changelog", ""), "models": updates, "voices": voices, "source": source}


def _check_disk_space(destination: Path, required: int) -> None:
    usage = shutil.disk_usage(destination.parent if destination.parent.exists() else destination.anchor)
    if usage.free < required + 100 * 1024 * 1024:
        raise ValueError("There is not enough free disk space for this model update.")


def install_assets(provider: str, version: str, assets: list[dict], model_metadata: dict | None = None) -> dict:
    if not SEMVER.fullmatch(version) or not re.fullmatch(r"[a-z0-9-]{2,40}", provider):
        raise ValueError("Invalid provider or model version.")
    if model_metadata and model_metadata.get("licenseType") == "non-commercial" and os.environ.get("FRAMEFORGE_VOICE_USAGE", "commercial").lower() != "personal":
        raise PermissionError("This model is available only in personal/non-commercial usage mode.")
    if not assets or len(assets) > 100:
        raise ValueError("A model update must contain between 1 and 100 files.")
    total = sum(int(asset.get("size", 0)) for asset in assets)
    if total <= 0 or total > MAX_ASSET_BYTES:
        raise ValueError("The model update exceeds the 15 GB installation limit.")
    target_root = MODEL_ROOT / provider
    target_root.mkdir(parents=True, exist_ok=True)
    _check_disk_space(target_root, total)
    staging = target_root / f".staging-{uuid.uuid4()}"
    staging.mkdir()
    try:
        for asset in assets:
            relative = Path(str(asset.get("path", "")))
            if relative.is_absolute() or ".." in relative.parts or relative.name == "install.json" or relative.suffix.lower() not in ALLOWED_ASSET_SUFFIXES:
                raise ValueError("The update includes an unsafe or unsupported asset path.")
            expected = str(asset.get("sha256", "")).lower()
            size = int(asset.get("size", -1))
            if not re.fullmatch(r"[a-f0-9]{64}", expected) or size < 0 or size > MAX_ASSET_BYTES:
                raise ValueError("Every update asset must include a valid SHA-256 checksum and size.")
            url = _https_url(str(asset.get("url", "")))
            destination = staging / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            request = urllib.request.Request(url, headers={"User-Agent": "Frameforge-VoiceStudio/1.0"})
            digest = hashlib.sha256()
            count = 0
            with urllib.request.urlopen(request, timeout=60) as response, destination.open("wb") as output:
                while chunk := response.read(1024 * 1024):
                    count += len(chunk)
                    if count > size or count > MAX_ASSET_BYTES:
                        raise ValueError("An update asset exceeded its declared size.")
                    digest.update(chunk)
                    output.write(chunk)
            if count != size or digest.hexdigest() != expected:
                raise ValueError(f"SHA-256 verification failed for {relative.name}.")
        manifest = {"provider": provider, "version": version, "assets": assets,
                    "installedAt": datetime.now(timezone.utc).isoformat(), "license": (model_metadata or {}).get("license"),
                    "licenseType": (model_metadata or {}).get("licenseType")}
        (staging / "install.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        target = target_root / "active"
        backup = target_root / ".previous"
        if target.exists():
            if backup.exists():
                shutil.rmtree(backup)
            os.replace(target, backup)
        os.replace(staging, target)
        return {"provider": provider, "version": version, "installed": True, "rollbackAvailable": backup.exists()}
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def install_voice_pack(voice: dict) -> dict:
    voice_id = str(voice.get("id", ""))
    version = str(voice.get("version", ""))
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{1,60}", voice_id) or not SEMVER.fullmatch(version):
        raise ValueError("Invalid voice pack ID or version.")
    if not str(voice.get("license", "")).strip():
        raise ValueError("The voice pack must declare its license.")
    assets = voice.get("assets", [])
    if len(assets) > 3 or not assets:
        raise ValueError("Voice packs must include at least a sample and may contain up to 3 assets.")
    sample = next((item for item in assets if Path(str(item.get("path", ""))).name == "sample.wav"), None)
    license_file = next((item for item in assets if Path(str(item.get("path", ""))).name == "license.txt"), None)
    if not sample or not license_file:
        raise ValueError("A voice pack needs sample.wav and license.txt with verified SHA-256 checksums.")
    target_root = DATA_ROOT / "registry" / "voices"
    target_root.mkdir(parents=True, exist_ok=True)
    staging = target_root / f".staging-{uuid.uuid4()}"
    staging.mkdir()
    try:
        for asset in assets:
            relative = Path(str(asset.get("path", "")))
            if relative.is_absolute() or ".." in relative.parts or relative.name not in {"sample.wav", "license.txt", "metadata.json"}:
                raise ValueError("Voice pack contains an unsafe filename.")
            expected = str(asset.get("sha256", "")).lower()
            size = int(asset.get("size", -1))
            if not re.fullmatch(r"[a-f0-9]{64}", expected) or size < 0 or size > 10 * 1024 * 1024:
                raise ValueError("Every voice pack asset must have a SHA-256 checksum and be no larger than 10 MB.")
            request = urllib.request.Request(_https_url(str(asset.get("url", ""))), headers={"User-Agent": "Frameforge-VoiceStudio/1.0"})
            digest = hashlib.sha256()
            count = 0
            destination = staging / relative.name
            with urllib.request.urlopen(request, timeout=40) as response, destination.open("wb") as output:
                while chunk := response.read(256 * 1024):
                    count += len(chunk)
                    if count > size:
                        raise ValueError("A voice pack asset exceeded its declared size.")
                    digest.update(chunk)
                    output.write(chunk)
            if count != size or digest.hexdigest() != expected:
                raise ValueError(f"SHA-256 verification failed for voice asset {relative.name}.")
        metadata = {key: value for key, value in voice.items() if key != "assets"}
        (staging / "metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
        final = target_root / voice_id
        backup = target_root / f".{voice_id}.previous"
        if final.exists():
            if backup.exists():
                shutil.rmtree(backup)
            os.replace(final, backup)
        os.replace(staging, final)
        return {"voiceId": voice_id, "version": version, "installed": True, "rollbackAvailable": backup.exists()}
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def cleanup_stale_staging(max_age_seconds: int = 24 * 60 * 60) -> int:
    removed = 0
    roots = [MODEL_ROOT, DATA_ROOT / "registry" / "voices"]
    cutoff = datetime.now(timezone.utc).timestamp() - max_age_seconds
    for root in roots:
        if not root.is_dir():
            continue
        for item in root.glob(".staging-*"):
            try:
                if item.stat().st_mtime < cutoff:
                    shutil.rmtree(item, ignore_errors=True)
                    removed += 1
            except OSError:
                continue
    return removed


def rollback(provider: str) -> dict:
    if not re.fullmatch(r"[a-z0-9-]{2,40}", provider):
        raise ValueError("Invalid provider.")
    root = MODEL_ROOT / provider
    backup = root / ".previous"
    if not backup.is_dir():
        raise ValueError("No previous model version is available for rollback.")
    active = root / "active"
    temporary = root / f".rollback-{uuid.uuid4()}"
    if active.exists():
        os.replace(active, temporary)
    os.replace(backup, active)
    if temporary.exists():
        os.replace(temporary, backup)
    return {"provider": provider, "rolledBack": True}


def registry_status() -> dict:
    registry = load_registry()
    usage = shutil.disk_usage(MODEL_ROOT if MODEL_ROOT.exists() else MODEL_ROOT.parent)
    models = []
    for model in registry.get("models", []):
        root = MODEL_ROOT / str(model.get("provider", ""))
        active = root / "active"
        manifest = next((active / name for name in ("frameforge-model.json", "frameforge-install.json", "install.json")
                         if (active / name).is_file()), active / "frameforge-model.json")
        installed = manifest.is_file()
        try:
            active_version = json.loads(manifest.read_text(encoding="utf-8")).get("version") if installed else None
        except (OSError, json.JSONDecodeError):
            active_version = None
            installed = False
        models.append({**model, "installed": installed, "active": installed,
                       "activeVersion": active_version,
                       "rollbackAvailable": (root / ".previous").is_dir()})
    return {"registryVersion": registry.get("registryVersion"), "models": models,
            "disk": {"freeBytes": usage.free, "totalBytes": usage.total}, "updateSourceConfigured": bool(REGISTRY_SOURCE or registry.get("updateSource"))}
