from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable

from config import MODEL_ROOT


BUILTIN_MODELS = {
    "kokoro": {
        "modelId": "hexgrad/Kokoro-82M",
        "revision": "f3ff3571791e39611d31c381e3a41a3af07b4987",
        "version": "1.0.0",
        "license": "Apache-2.0",
        "estimatedBytes": 400_000_000,
        "requiredFiles": [
            "config.json", "kokoro-v1_0.pth",
            *[f"voices/{voice}.pt" for voice in (
                "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
                "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
                "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
                "ef_dora", "em_alex", "em_santa", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi",
                "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo",
                "pf_dora", "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi",
                "zm_yunjian", "zm_yunxi", "zm_yunxia", "zm_yunyang",
            )],
        ],
        "packages": ["kokoro==0.9.4", "spacy==3.8.18"],
        "runtimeSupported": True,
    },
    "cosyvoice": {
        "modelId": "FunAudioLLM/Fun-CosyVoice3-0.5B-2512",
        "revision": "29e01c4e8d000f4bcd70751be16fa94bf3d85a18",
        "version": "3.0.0",
        "license": "Apache-2.0",
        "estimatedBytes": 7_000_000_000,
        "requiredFiles": [
            "CosyVoice-BlankEN/config.json", "CosyVoice-BlankEN/generation_config.json",
            "CosyVoice-BlankEN/merges.txt", "CosyVoice-BlankEN/model.safetensors",
            "CosyVoice-BlankEN/tokenizer_config.json", "CosyVoice-BlankEN/vocab.json",
            "campplus.onnx", "config.json", "configuration.json", "cosyvoice3.yaml",
            "flow.decoder.estimator.fp32.onnx", "flow.pt", "hift.pt", "llm.pt",
            "speech_tokenizer_v3.onnx",
        ],
        "packages": [],
        "runtimeSupported": False,
    },
}


def model_manifest(provider: str, model_dir: Path) -> dict | None:
    definition = BUILTIN_MODELS.get(provider)
    if not definition:
        return None
    try:
        manifest = json.loads((model_dir / "frameforge-model.json").read_text(encoding="utf-8"))
        if manifest.get("provider") != provider or manifest.get("modelId") != definition["modelId"] or manifest.get("revision") != definition["revision"]:
            return None
        for name, asset in manifest.get("assets", {}).items():
            file = model_dir / name
            if not file.is_file() or file.stat().st_size != asset.get("size"):
                return None
        if not all((model_dir / name).is_file() for name in definition["requiredFiles"]):
            return None
        return manifest
    except (OSError, ValueError, TypeError):
        return None


def install_builtin_model(provider: str, progress: Callable[[dict], None] | None = None) -> dict:
    definition = BUILTIN_MODELS.get(provider)
    if not definition:
        raise ValueError("That model does not have a built-in installer.")
    target_root = MODEL_ROOT / provider
    target_root.mkdir(parents=True, exist_ok=True)
    required = definition["requiredFiles"]
    active = target_root / "active"
    active_manifest = model_manifest(provider, active)
    if active_manifest:
        staging = active
        assets = active_manifest["assets"]
        total_bytes = sum(int(item["size"]) for item in assets.values())
    else:
        required_free = definition["estimatedBytes"] + (1_000_000_000 if provider == "cosyvoice" else 500_000_000)
        if shutil.disk_usage(target_root).free < required_free:
            raise ValueError(f"Free at least {required_free / 1_000_000_000:.1f} GB before downloading this model.")
        if progress:
            progress({"stage": "Checking the official model files", "progress": 2})
        import truststore
        truststore.inject_into_ssl()
        from huggingface_hub import HfApi, snapshot_download

        info = HfApi().model_info(definition["modelId"], revision=definition["revision"], files_metadata=True)
        available = {item.rfilename: item for item in (info.siblings or [])}
        missing = [name for name in required if name not in available or not available[name].size]
        if missing:
            raise RuntimeError("The official model repository is missing required files: " + ", ".join(missing))
        assets = {name: {"size": int(available[name].size), "hubBlobId": getattr(available[name], "blob_id", None)} for name in required}
        total_bytes = sum(item["size"] for item in assets.values())
        if shutil.disk_usage(target_root).free < total_bytes + 500_000_000:
            raise ValueError(f"This download needs about {total_bytes / 1_000_000_000:.1f} GB plus temporary space; free more disk space and retry.")

        staging = target_root / ".staging-download"
        staging.mkdir(parents=True, exist_ok=True)
        patterns = required
        if progress:
            progress({"stage": f"Downloading {definition['modelId']} ({total_bytes / 1_000_000_000:.1f} GB)", "progress": 5, "totalBytes": total_bytes})
        snapshot_download(repo_id=definition["modelId"], revision=definition["revision"], local_dir=str(staging), allow_patterns=patterns, max_workers=4)

        if progress:
            progress({"stage": "Verifying downloaded model files", "progress": 88, "totalBytes": total_bytes})
        for name, metadata in assets.items():
            file = staging / name
            if not file.is_file() or file.stat().st_size != metadata["size"]:
                raise RuntimeError(f"The downloaded model file {name} is incomplete. Retry the download to resume it.")
        manifest = {"provider": provider, "modelId": definition["modelId"], "version": definition["version"],
                    "revision": definition["revision"], "source": f"https://huggingface.co/{definition['modelId']}",
                    "license": definition["license"], "verifiedByHubRevisionAndSize": True,
                    "installedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "assets": assets}
        (staging / "frameforge-model.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    if progress:
        progress({"stage": "Installing the Kokoro inference runtime" if definition["packages"] else "Finishing model installation", "progress": 92, "totalBytes": total_bytes})
    if definition["packages"] and importlib.util.find_spec("hatchling") is None:
        tooling = subprocess.run([sys.executable, "-m", "pip", "install", "--use-feature=truststore", "hatchling"], capture_output=True, text=True, timeout=1800)
        if tooling.returncode:
            lines = [line for line in (tooling.stderr or tooling.stdout).splitlines() if line.strip() and not line.lstrip().startswith("[notice]")]
            raise RuntimeError("Could not prepare the Kokoro installer: " + ("\n".join(lines[-8:]) if lines else "pip failed."))
    for package in definition["packages"]:
        result = subprocess.run([sys.executable, "-m", "pip", "install", "--use-feature=truststore", "--no-build-isolation", package], capture_output=True, text=True, timeout=1800)
        if result.returncode:
            lines = [line for line in (result.stderr or result.stdout).splitlines() if line.strip() and not line.lstrip().startswith("[notice]")]
            raise RuntimeError("Could not install Kokoro runtime: " + ("\n".join(lines[-8:]) if lines else "pip failed."))
    if provider == "kokoro":
        english_model = "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"
        result = subprocess.run([sys.executable, "-m", "pip", "install", "--use-feature=truststore", "--no-deps", english_model], capture_output=True, text=True, timeout=1800)
        if result.returncode:
            lines = [line for line in (result.stderr or result.stdout).splitlines() if line.strip() and not line.lstrip().startswith("[notice]")]
            raise RuntimeError("Could not install Kokoro's English language model: " + ("\n".join(lines[-8:]) if lines else "pip failed."))
        if not all(importlib.util.find_spec(module) for module in ("kokoro", "misaki", "spacy", "en_core_web_sm")):
            raise RuntimeError("Kokoro or its English language model did not install successfully.")

    previous = target_root / ".previous"
    if staging != active and active.exists():
        if previous.exists():
            shutil.rmtree(previous)
        os.replace(active, previous)
    if staging != active:
        os.replace(staging, active)
    kokoro_runtime_ready = all(importlib.util.find_spec(name) for name in ("kokoro", "misaki", "spacy", "en_core_web_sm"))
    return {"provider": provider, "modelId": definition["modelId"], "version": definition["version"],
            "modelInstalled": True, "dependenciesInstalled": bool(definition["runtimeSupported"] and kokoro_runtime_ready),
            "runtimeSupported": definition["runtimeSupported"], "downloadedBytes": total_bytes}


def model_downloaded_bytes(provider: str) -> int:
    definition = BUILTIN_MODELS.get(provider)
    if not definition:
        return 0
    staging = MODEL_ROOT / provider / ".staging-download"
    if not staging.is_dir():
        return 0
    total = 0
    for name in definition["requiredFiles"]:
        file = staging / name
        try:
            total += min(file.stat().st_size, 15_000_000_000)
        except OSError:
            pass
    cache = staging / ".cache" / "huggingface" / "download"
    if cache.is_dir():
        for file in cache.rglob("*.incomplete"):
            try:
                total += file.stat().st_size
            except OSError:
                pass
    return total
