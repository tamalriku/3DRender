from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path


class VoiceProvider(ABC):
    id = "base"
    model_id = ""
    license = ""
    license_type = "permissive"
    languages: tuple[str, ...] = ()
    sample_rate = 24000
    max_text_length = 900
    output_formats = ("wav",)
    supports_cloning = False
    preset_voices: tuple[dict, ...] = ()

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        self.model_dir = Path(model_dir)
        self.usage_mode = usage_mode

    @abstractmethod
    def health(self) -> dict:
        raise NotImplementedError

    @abstractmethod
    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        raise NotImplementedError

    def capabilities(self) -> dict:
        return {"provider": self.id, "modelId": self.model_id, "languages": list(self.languages),
                "cloning": self.supports_cloning, "presetVoices": list(self.preset_voices),
                "maximumTextLength": self.max_text_length, "sampleRate": self.sample_rate,
                "outputFormats": list(self.output_formats), "hardware": self.hardware_requirements(),
                "license": self.license, "licenseType": self.license_type,
                "commercialUse": self.license_type != "non-commercial", "experimental": False}

    def prepare(self) -> None:
        return None

    def unload(self) -> None:
        if hasattr(self, "_model"):
            self._model = None
        if hasattr(self, "_pipeline"):
            self._pipeline = None
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except ImportError:
            pass

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 8, "recommendedRamGb": 16, "gpu": "Optional; CPU fallback is available"}

    def listVoices(self) -> list[dict]:
        state = self.health()
        return [dict(voice, provider=self.id, modelId=self.model_id, license=self.license,
                     commercialUse=self.license_type != "non-commercial", available=bool(state.get("available")),
                     modelInstalled=bool(state.get("modelInstalled")), dependenciesInstalled=bool(state.get("dependenciesInstalled")),
                     modelInstallable=bool(state.get("modelInstallable")), installMessage=state.get("message"))
                for voice in self.preset_voices]

    def createVoiceProfile(self, referenceAudio: str, metadata: dict) -> dict:
        if not self.supports_cloning:
            raise RuntimeError(f"{self.id} does not support voice cloning.")
        return {"referenceAudio": referenceAudio, "provider": self.id, "metadata": metadata}

    def generateSegment(self, **kwargs):
        return self.generateSpeech(**kwargs)
