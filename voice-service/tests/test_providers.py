import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from providers.chatterbox import ChatterboxProvider
from providers.cosyvoice import CosyVoiceProvider
from providers.f5_tts import F5TTSProvider
from providers.kokoro import KokoroProvider


def test_provider_capability_contract_and_licenses(tmp_path):
    providers = [ChatterboxProvider(tmp_path), CosyVoiceProvider(tmp_path), F5TTSProvider(tmp_path, "personal"), KokoroProvider(tmp_path)]
    for provider in providers:
        capabilities = provider.capabilities()
        assert capabilities["provider"] == provider.id
        assert capabilities["languages"] and capabilities["maximumTextLength"] > 0
        assert capabilities["sampleRate"] and capabilities["outputFormats"]
    assert providers[0].license == "MIT"
    assert providers[1].license == "Apache-2.0"
    assert providers[2].license_type == "non-commercial"
    assert providers[3].license == "Apache-2.0"


def test_f5_provider_refuses_commercial_usage(tmp_path):
    provider = F5TTSProvider(tmp_path, "commercial")
    assert provider.health()["available"] is False


def test_kokoro_exposes_all_downloaded_multilingual_presets():
    provider = KokoroProvider(Path("."))
    voices = provider.preset_voices
    assert len(voices) == 54
    assert len({voice["id"] for voice in voices}) == 54
    assert {voice["languages"][0] for voice in voices} == {"en", "es", "fr", "hi", "it", "ja", "pt", "zh"}
