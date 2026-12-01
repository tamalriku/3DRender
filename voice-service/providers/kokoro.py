from __future__ import annotations

import importlib.util
from pathlib import Path

from providers.base import VoiceProvider

_VOICES = (
    ("af_heart", "Heart", "female", "American English", "warm narration"),
    ("af_bella", "Bella", "female", "American English", "expressive explainer"),
    ("af_nicole", "Nicole", "female", "American English", "podcast and narration"),
    ("am_adam", "Adam", "male", "American English", "documentary"),
    ("am_michael", "Michael", "male", "American English", "conversational narration"),
    ("bf_emma", "Emma", "female", "British English", "polished narration"),
    ("bf_isabella", "Isabella", "female", "British English", "documentary"),
    ("bm_george", "George", "male", "British English", "documentary"),
)


class KokoroProvider(VoiceProvider):
    id = "kokoro"
    model_id = "hexgrad/Kokoro-82M"
    license = "Apache-2.0"
    languages = ("en", "ja", "zh", "es", "fr", "hi", "it", "pt")
    sample_rate = 24000
    max_text_length = 900
    supports_cloning = False
    preset_voices = tuple({"id": item[0], "displayName": item[1], "description": item[4], "genderPresentation": item[2], "ageRange": "unspecified", "accent": item[3], "languages": ["en"], "useCases": ["narration", "explainer", "podcast"], "qualityTier": "standard", "sampleAudioUrl": None, "downloadable": False, "cached": False, "remoteReferenceOnly": False, "supportsCloning": False} for item in _VOICES)

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        super().__init__(model_dir, usage_mode)
        self._pipeline = None

    def prepare(self):
        return self._pipeline

    def health(self) -> dict:
        installed = importlib.util.find_spec("kokoro") is not None
        has_model = self.model_dir.is_dir() and any(self.model_dir.rglob("*.onnx")) if self.model_dir.exists() else False
        return {"provider": self.id, "available": installed and has_model, "dependenciesInstalled": installed,
                "modelInstalled": has_model, "modelId": self.model_id,
                "message": None if installed and has_model else "Install Kokoro and its model files to enable the preset voices."}

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 2, "recommendedRamGb": 4, "gpu": "CPU is supported; GPU is optional", "modelDownloadGb": 0.5}

    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        import io
        import numpy as np
        import soundfile as sf
        lang = "b" if voiceId.startswith("b") else "a"
        if self._pipeline is None:
            from kokoro import KPipeline
            self._pipeline = KPipeline(lang_code=lang)
        pipeline = self._pipeline
        audio = np.concatenate([chunk for _, _, chunk in pipeline(text, voice=voiceId, speed=speed)])
        output = io.BytesIO()
        sf.write(output, audio, self.sample_rate, format="WAV")
        return output.getvalue(), self.sample_rate
