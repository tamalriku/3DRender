from __future__ import annotations

import importlib.util
from pathlib import Path

from providers.base import VoiceProvider
from model_installer import model_manifest

_VOICE_IDS = (
    "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
    "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
    "ef_dora", "em_alex", "em_santa", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi",
    "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo",
    "pf_dora", "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi",
    "zm_yunjian", "zm_yunxi", "zm_yunxia", "zm_yunyang",
)
_LANGUAGES = {
    "a": ("en", "American English"), "b": ("en", "British English"),
    "e": ("es", "Spanish"), "f": ("fr", "French"), "h": ("hi", "Hindi"),
    "i": ("it", "Italian"), "j": ("ja", "Japanese"), "p": ("pt", "Brazilian Portuguese"),
    "z": ("zh", "Chinese"),
}


def _voice_metadata(voice_id: str) -> dict:
    language, accent = _LANGUAGES[voice_id[0]]
    voice_name = voice_id.split("_", 1)[1].replace("_", " ").title()
    return {
        "id": voice_id, "displayName": voice_name,
        "description": f"Kokoro preset voice · {accent}",
        "genderPresentation": "female" if voice_id[1] == "f" else "male",
        "ageRange": "unspecified", "accent": accent, "languages": [language],
        "useCases": ["narration", "explainer", "documentary", "podcast"],
        "qualityTier": "standard", "sampleAudioUrl": None, "downloadable": False,
        "cached": False, "remoteReferenceOnly": False, "supportsCloning": False,
    }


class KokoroProvider(VoiceProvider):
    id = "kokoro"
    model_id = "hexgrad/Kokoro-82M"
    license = "Apache-2.0"
    languages = ("en", "ja", "zh", "es", "fr", "hi", "it", "pt")
    sample_rate = 24000
    max_text_length = 900
    supports_cloning = False
    preset_voices = tuple(_voice_metadata(voice_id) for voice_id in _VOICE_IDS)

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        super().__init__(model_dir, usage_mode)
        self._pipeline = None
        self._model = None

    def prepare(self):
        return self._load("a")

    def health(self) -> dict:
        installed = all(importlib.util.find_spec(module) is not None for module in ("kokoro", "misaki", "spacy", "en_core_web_sm"))
        has_model = model_manifest(self.id, self.model_dir) is not None
        return {"provider": self.id, "available": installed and has_model, "dependenciesInstalled": installed,
                "modelInstalled": has_model, "modelInstallable": True, "modelId": self.model_id,
                "message": None if installed and has_model else "Download the official Kokoro model, inference runtime, and English language data to enable these preset voices."}

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 2, "recommendedRamGb": 4, "gpu": "CPU is supported; GPU is optional", "modelDownloadGb": 0.5}

    def _load(self, lang_code: str):
        if self._model is None:
            import torch
            from kokoro.model import KModel
            self._model = KModel(config=str(self.model_dir / "config.json"), model=str(self.model_dir / "kokoro-v1_0.pth"))
            device = "cuda" if torch.cuda.is_available() else "cpu"
            self._model = self._model.to(device).eval()
        if self._pipeline is None or self._pipeline.lang_code != lang_code:
            from kokoro import KPipeline
            self._pipeline = KPipeline(lang_code=lang_code, model=self._model)
        return self._pipeline

    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        import io
        import numpy as np
        import soundfile as sf
        lang = voiceId[0]
        voice_path = self.model_dir / "voices" / f"{voiceId}.pt"
        if not voice_path.is_file():
            raise RuntimeError("The selected Kokoro voice file is missing. Download Kokoro again from Voice Studio.")
        pipeline = self._load(lang)
        chunks = [audio for _, _, audio in pipeline(text, voice=str(voice_path), speed=speed)]
        if not chunks:
            raise RuntimeError("Kokoro did not return any audio for this script segment.")
        audio = np.concatenate(chunks)
        output = io.BytesIO()
        sf.write(output, audio, self.sample_rate, format="WAV")
        return output.getvalue(), self.sample_rate
