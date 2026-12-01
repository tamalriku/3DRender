from __future__ import annotations

import importlib.util
from pathlib import Path

from providers.base import VoiceProvider


class F5TTSProvider(VoiceProvider):
    id = "f5-tts"
    model_id = "SWivid/F5-TTS"
    license = "CC-BY-NC-4.0"
    license_type = "non-commercial"
    languages = ("en", "zh")
    sample_rate = 24000
    max_text_length = 900
    supports_cloning = True
    preset_voices = ()

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        super().__init__(model_dir, usage_mode)
        self._model = None

    def prepare(self):
        if self.usage_mode != "personal":
            raise PermissionError("F5-TTS official weights are CC-BY-NC-4.0 and are available only in personal/non-commercial mode.")
        if self._model is None:
            try:
                from f5_tts.api import F5TTS
                ckpt = next(self.model_dir.rglob("*.safetensors"))
                vocab = next(self.model_dir.rglob("vocab.txt"))
            except (ImportError, StopIteration) as exc:
                raise RuntimeError("Install F5-TTS and its model checkpoint and vocabulary before selecting it.") from exc
            self._model = F5TTS(ckpt_file=str(ckpt), vocab_file=str(vocab))
        return self._model

    def health(self) -> dict:
        installed = importlib.util.find_spec("f5_tts") is not None
        weights = self.model_dir.exists() and any(self.model_dir.rglob("*.safetensors")) if self.model_dir.exists() else False
        return {"provider": self.id, "available": installed and weights and self.usage_mode == "personal",
                "dependenciesInstalled": installed, "modelInstalled": weights, "modelId": self.model_id,
                "license": self.license, "blockedByUsageMode": self.usage_mode != "personal",
                "message": "Official pretrained weights are available only for personal/non-commercial use." if self.usage_mode != "personal" else None}

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 8, "recommendedRamGb": 16, "gpu": "CUDA GPU recommended; CPU fallback available", "vramGbRecommended": 8}

    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        if self.usage_mode != "personal":
            raise PermissionError("F5-TTS official weights are available only in personal/non-commercial mode.")
        if not referenceAudio or not referenceText:
            raise ValueError("F5-TTS needs an authorized reference audio and its transcript.")
        import io
        import soundfile as sf
        model = self.prepare()
        wav, sample_rate, _ = model.infer(ref_file=referenceAudio, ref_text=referenceText, gen_text=text, speed=speed)
        output = io.BytesIO()
        sf.write(output, wav, sample_rate, format="WAV")
        return output.getvalue(), sample_rate
