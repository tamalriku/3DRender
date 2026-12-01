from __future__ import annotations

import importlib.util
from pathlib import Path

from providers.base import VoiceProvider
from model_installer import model_manifest


class CosyVoiceProvider(VoiceProvider):
    id = "cosyvoice"
    model_id = "FunAudioLLM/Fun-CosyVoice3-0.5B-2512"
    license = "Apache-2.0"
    languages = ("zh", "en", "fr", "es", "ja", "ko", "it", "ru", "de")
    sample_rate = 24000
    max_text_length = 900
    supports_cloning = True
    preset_voices = ({"id": "cosyvoice3-default", "displayName": "CosyVoice 3", "description": "Multilingual zero-shot synthesis; use an authorized reference recording to match a voice.", "genderPresentation": "unspecified", "ageRange": "unspecified", "accent": "varies by language", "languages": list(languages), "useCases": ["narration", "documentary", "explainer", "advertisement"], "qualityTier": "premium", "sampleAudioUrl": None, "downloadable": False, "cached": False, "remoteReferenceOnly": False, "supportsCloning": True},)

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        super().__init__(model_dir, usage_mode)
        self._model = None

    def prepare(self):
        if self._model is None:
            try:
                from cosyvoice.cli.cosyvoice import CosyVoice3
            except ImportError as exc:
                raise RuntimeError("Install the CosyVoice source package before selecting this provider.") from exc
            self._model = CosyVoice3(str(self.model_dir), load_trt=False, load_vllm=False, fp16=False)
        return self._model

    def health(self) -> dict:
        dependencies_installed = importlib.util.find_spec("cosyvoice") is not None
        installed = model_manifest(self.id, self.model_dir) is not None
        available = dependencies_installed and installed
        return {"provider": self.id, "available": available, "dependenciesInstalled": dependencies_installed,
                "modelInstalled": installed, "modelInstallable": True, "modelId": self.model_id,
                "message": None if available else ("The model files are downloaded, but the CosyVoice runtime is not installed." if installed else "Download the official Apache-2.0 model files to enable CosyVoice.")}

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 16, "recommendedRamGb": 32, "gpu": "NVIDIA CUDA recommended; CPU use is slower", "vramGbRecommended": 12, "modelDownloadGb": 6.8}

    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        if not referenceAudio:
            raise ValueError("CosyVoice zero-shot generation needs an authorized reference recording.")
        import io
        import soundfile as sf
        model = self.prepare()
        chunks = model.inference_zero_shot(text, referenceText or "", referenceAudio, stream=False)
        audio = next(chunks)["tts_speech"].squeeze().cpu().numpy()
        output = io.BytesIO()
        sf.write(output, audio, model.sample_rate, format="WAV")
        return output.getvalue(), model.sample_rate
