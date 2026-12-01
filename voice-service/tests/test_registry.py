import hashlib
import json
import sys
from pathlib import Path

import pytest

SERVICE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE))

import registry.updater as updater


def test_registry_catalog_and_license_metadata():
    registry = updater.load_registry()
    assert registry["schemaVersion"] == 1
    assert {model["provider"] for model in registry["models"]} >= {"chatterbox", "cosyvoice", "f5-tts", "kokoro"}
    assert next(model for model in registry["models"] if model["provider"] == "f5-tts")["licenseType"] == "non-commercial"


def test_first_install_is_available_even_when_registry_versions_match(tmp_path, monkeypatch):
    monkeypatch.setattr(updater, "MODEL_ROOT", tmp_path / "models")
    remote = {"schemaVersion": 1, "registryVersion": "1.0.1", "models": [
        {"provider": "chatterbox", "modelId": "ResembleAI/chatterbox", "version": "3.0.0", "license": "MIT", "licenseType": "permissive", "assets": [{"path": "model.safetensors", "url": "https://example.test/model", "size": 1, "sha256": "0" * 64}]}
    ], "voices": []}
    monkeypatch.setattr(updater, "_fetch_json", lambda _source: remote)
    result = updater.check_updates("https://example.test/registry.json")
    assert result["available"] is True
    assert result["models"][0]["provider"] == "chatterbox"


def test_install_checks_hash_then_atomically_promotes(tmp_path, monkeypatch):
    monkeypatch.setattr(updater, "MODEL_ROOT", tmp_path / "models")
    payload = b"safe weights"
    digest = hashlib.sha256(payload).hexdigest()

    class Response:
        def __enter__(self): return self
        def __exit__(self, *_): return None
        def read(self, _size):
            nonlocal payload
            result, payload = payload, b""
            return result

    monkeypatch.setattr(updater.urllib.request, "urlopen", lambda *_args, **_kwargs: Response())
    installed = updater.install_assets("test-model", "1.0.0", [{"path": "weights.bin", "url": "https://example.test/model.bin", "sha256": digest, "size": len(b"safe weights")}], {"license": "MIT", "licenseType": "permissive"})
    assert installed["installed"] is True
    assert (tmp_path / "models/test-model/active/weights.bin").read_bytes() == b"safe weights"


def test_bad_checksum_never_activates_model(tmp_path, monkeypatch):
    monkeypatch.setattr(updater, "MODEL_ROOT", tmp_path / "models")
    payload = b"bad"

    class Response:
        def __enter__(self): return self
        def __exit__(self, *_): return None
        def read(self, _size):
            nonlocal payload
            result, payload = payload, b""
            return result

    monkeypatch.setattr(updater.urllib.request, "urlopen", lambda *_args, **_kwargs: Response())
    with pytest.raises(ValueError, match="SHA-256"):
        updater.install_assets("test-model", "1.0.0", [{"path": "weights.bin", "url": "https://example.test/model.bin", "sha256": "0" * 64, "size": 3}])
    assert not (tmp_path / "models/test-model/active").exists()


def test_rollback_swaps_previous_and_active(tmp_path, monkeypatch):
    monkeypatch.setattr(updater, "MODEL_ROOT", tmp_path / "models")
    root = tmp_path / "models/test-model"
    (root / "active").mkdir(parents=True)
    (root / "active/version").write_text("2")
    (root / ".previous").mkdir()
    (root / ".previous/version").write_text("1")
    updater.rollback("test-model")
    assert (root / "active/version").read_text() == "1"
    assert (root / ".previous/version").read_text() == "2"
