from __future__ import annotations

import importlib.util
import json
import os
import shutil
from pathlib import Path

from providers.base import VoiceProvider


class ChatterboxProvider(VoiceProvider):
    id = "chatterbox"
    model_id = "ResembleAI/chatterbox"
    license = "MIT"
    languages = ("ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh")
    sample_rate = 24000
    max_text_length = 900
    supports_cloning = True
    preset_voices = ({"id": "chatterbox-default", "displayName": "Chatterbox Studio", "description": "Natural multilingual narration; provide a reference recording to match a voice.", "genderPresentation": "unspecified", "ageRange": "unspecified", "accent": "varies by language", "languages": list(languages), "useCases": ["narration", "documentary", "explainer"], "qualityTier": "premium", "sampleAudioUrl": None, "downloadable": False, "cached": False, "remoteReferenceOnly": False, "supportsCloning": True},)

    def __init__(self, model_dir: Path, usage_mode: str = "commercial"):
        super().__init__(model_dir, usage_mode)
        self._model = None
        self._device = "cpu"

    def health(self) -> dict:
        installed = importlib.util.find_spec("chatterbox") is not None
        required = ("ve.pt", "s3gen.pt", "grapheme_mtl_merged_expanded_v1.json", "t3_mtl23ls_v3.safetensors")
        install_manifest = self.model_dir / "frameforge-install.json"
        verified_install = False
        try:
            manifest = json.loads(install_manifest.read_text(encoding="utf-8"))
            assets = manifest.get("assets", {})
            verified_install = (manifest.get("provider") == self.id and manifest.get("modelId") == self.model_id
                                and manifest.get("sha256Verified") is True
                                and all((self.model_dir / name).is_file()
                                        and (self.model_dir / name).stat().st_size == assets.get(name, {}).get("size")
                                        and len(assets.get(name, {}).get("sha256", "")) == 64 for name in required))
        except (OSError, ValueError, TypeError):
            verified_install = False
        weights_cached = self.model_dir.is_dir() and verified_install and all((self.model_dir / name).is_file() for name in required)
        has_preset_conditionals = (self.model_dir / "conds.pt").is_file()
        return {"provider": self.id, "available": installed and weights_cached, "dependenciesInstalled": installed,
                "modelInstalled": weights_cached, "presetAvailable": installed and weights_cached and has_preset_conditionals, "modelId": self.model_id,
                "message": None if installed and weights_cached else "Install the Chatterbox runtime and model weights to use this voice."}

    def listVoices(self) -> list[dict]:
        voice = dict(self.preset_voices[0], provider=self.id, modelId=self.model_id, license=self.license,
                     commercialUse=True, available=bool(self.health().get("presetAvailable")))
        return [voice]

    def _load(self):
        if self._model is not None:
            return self._model
        import torch
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
        if torch.cuda.is_available():
            self._device = "cuda"
        elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            self._device = "mps"
        # Chatterbox 0.1.7's from_local reads the v2 filename and has no t3_model parameter.
        # V2 and V3 use the same multilingual architecture; point its expected path at the
        # verified V3 tensor file without copying the 2+ GB checkpoint when hardlinks work.
        v3_weights = self.model_dir / "t3_mtl23ls_v3.safetensors"
        legacy_path = self.model_dir / "t3_mtl23ls_v2.safetensors"
        if not v3_weights.is_file():
            raise RuntimeError("The verified Chatterbox V3 T3 weights are missing. Run npm run setup:voice.")
        if legacy_path.exists() and not os.path.samefile(v3_weights, legacy_path):
            legacy_path.unlink()
        if not legacy_path.exists():
            try:
                os.link(v3_weights, legacy_path)
            except OSError:
                shutil.copyfile(v3_weights, legacy_path)
        self._model = ChatterboxMultilingualTTS.from_local(self.model_dir, device=self._device)
        return self._model

    def prepare(self):
        return self._load()

    def hardware_requirements(self) -> dict:
        return {"minimumRamGb": 8, "recommendedRamGb": 16, "gpu": "CUDA or ROCm GPU recommended; CPU fallback available", "vramGbRecommended": 8}

    def generateSpeech(self, *, text: str, voiceId: str, language: str, speed: float, format: str, referenceAudio: str | None = None, referenceText: str | None = None) -> tuple[bytes, int]:
        import io
        import soundfile as sf
        model = self._load()
        kwargs = {"language_id": language}
        if referenceAudio:
            kwargs["audio_prompt_path"] = referenceAudio
        audio = model.generate(text, **kwargs)
        output = io.BytesIO()
        sf.write(output, audio.detach().cpu().squeeze().numpy(), model.sr, format="WAV")
        return output.getvalue(), model.sr
