import io
import sys
import wave
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SERVICE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE))

import app as voice_app
import storage
from security import validate_audio_file


def wav_bytes(seconds=4):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(24000)
        stream.writeframes(b"\0\0" * 24000 * seconds)
    return buffer.getvalue()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_app, "DATA_ROOT", tmp_path / "data")
    monkeypatch.setattr(voice_app, "MODEL_ROOT", tmp_path / "models")
    monkeypatch.setattr(storage, "DATA_ROOT", tmp_path / "data")
    yield TestClient(voice_app.app)


def test_health_catalog_and_script_tools(client):
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["service"] == "local"
    headers = {"X-Voice-Session": "88b642c3-88d3-44a8-a4ae-d3d9f7e3d2c1"}
    assert client.get("/voices/presets", headers=headers).status_code == 200
    cleaned = client.post("/script/clean", headers=headers, json={"text": "Hello!!! [pause] world."})
    assert cleaned.status_code == 200
    assert cleaned.json()["text"] == "Hello! world."


def test_consent_required_and_audio_validation(client):
    headers = {"X-Voice-Session": "88b642c3-88d3-44a8-a4ae-d3d9f7e3d2c1"}
    no_consent = client.post("/voices", headers=headers, data={"name": "Test"}, files={"file": ("sample.wav", wav_bytes(), "audio/wav")})
    assert no_consent.status_code == 400
    with pytest.raises(ValueError, match="at least"):
        validate_audio_file(wav_bytes(1), "sample.wav")
    with pytest.raises(ValueError, match="contents do not match"):
        validate_audio_file(b"not an audio file", "sample.wav")


def test_reject_invalid_session(client):
    assert client.get("/voices").status_code == 400
    assert client.get("/registry/status", headers={"X-Voice-Session": "not-a-session"}).status_code == 400


def test_optional_models_have_direct_installer_actions(client, monkeypatch):
    for provider_id in ("kokoro", "cosyvoice"):
        monkeypatch.setattr(voice_app.PROVIDERS[provider_id], "health", lambda: {
            "available": False, "dependenciesInstalled": False, "modelInstalled": False, "modelInstallable": True,
        })
    headers = {"X-Voice-Session": "88b642c3-88d3-44a8-a4ae-d3d9f7e3d2c1"}
    catalog = client.get("/voices/presets", headers=headers).json()
    optional = [voice for voice in catalog["voices"] if voice["provider"] in {"kokoro", "cosyvoice"}]
    assert optional
    assert all(voice["modelInstallable"] for voice in optional)
    assert all(not voice["modelInstalled"] for voice in optional)
    assert client.post("/models/install", headers=headers, json={"provider": "unknown"}).status_code == 400


def test_profile_consent_owner_scope_edit_and_delete(client, monkeypatch):
    class Provider:
        id = "chatterbox"
        license = "MIT"
        license_type = "permissive"
        model_id = "test-model"
        languages = ("en",)
        supports_cloning = True
        def health(self): return {"available": True}
        def createVoiceProfile(self, *_): return {}

    monkeypatch.setitem(voice_app.PROVIDERS, "chatterbox", Provider())
    monkeypatch.setattr(voice_app, "convert_to_wav", lambda src, dst, _ffmpeg: dst.write_bytes(src.read_bytes()))
    owner = "88b642c3-88d3-44a8-a4ae-d3d9f7e3d2c1"
    stranger = "792b2f10-e146-48b8-8376-8ad07d60d391"
    headers = {"X-Voice-Session": owner}
    response = client.post("/voices", headers=headers, data={"name": "My voice", "ownsVoice": "true", "understandsRights": "true"}, files={"file": ("reference.wav", wav_bytes(), "audio/wav")})
    assert response.status_code == 200, response.text
    voice_id = response.json()["voice"]["id"]
    assert client.patch(f"/voices/{voice_id}", headers={"X-Voice-Session": stranger}, json={"name": "No"}).status_code == 404
    assert client.delete(f"/voices/{voice_id}", headers={"X-Voice-Session": stranger}).status_code == 404
    assert client.patch(f"/voices/{voice_id}", headers=headers, json={"name": "Updated", "tags": ["warm"]}).json()["name"] == "Updated"
    assert client.delete(f"/voices/{voice_id}", headers=headers).json()["deleted"] is True
