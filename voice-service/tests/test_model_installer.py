import json
import sys
from pathlib import Path

SERVICE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE))

from model_installer import BUILTIN_MODELS, model_manifest


def test_builtin_model_catalog_is_pinned_and_allowlisted():
    assert BUILTIN_MODELS["kokoro"]["revision"] != "main"
    assert BUILTIN_MODELS["cosyvoice"]["revision"] != "main"
    assert "kokoro-v1_0.pth" in BUILTIN_MODELS["kokoro"]["requiredFiles"]
    assert "llm.pt" in BUILTIN_MODELS["cosyvoice"]["requiredFiles"]
    assert model_manifest("arbitrary", Path(".")) is None


def test_model_manifest_requires_all_files_and_exact_sizes(tmp_path):
    provider = "kokoro"
    definition = BUILTIN_MODELS[provider]
    assets = {}
    for name in definition["requiredFiles"]:
        file = tmp_path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b"x")
        assets[name] = {"size": 1, "hubBlobId": "test"}
    marker = {"provider": provider, "modelId": definition["modelId"], "revision": definition["revision"], "assets": assets}
    (tmp_path / "frameforge-model.json").write_text(json.dumps(marker), encoding="utf-8")
    assert model_manifest(provider, tmp_path) is not None
    (tmp_path / definition["requiredFiles"][0]).write_bytes(b"changed")
    assert model_manifest(provider, tmp_path) is None
