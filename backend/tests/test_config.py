import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.config import load_settings
from app.media.probe import guess_mime, kind_of, probe
from app.providers.registry import ProviderRegistry

BACKEND = Path(__file__).resolve().parent.parent


def cfg(id, adapter, enabled=True, **settings):
    return SimpleNamespace(id=id, adapter=adapter, name=id, enabled=enabled, settings=settings)


def test_example_config():
    s = load_settings(BACKEND / "config.example.toml")
    assert s.base_dir == BACKEND
    assert s.database_url.startswith("sqlite+aiosqlite:///") and s.database_url.endswith("data/flipbook.db")
    assert [p.id for p in s.providers] == ["mock", "minimax_local", "aigate_i2v"]


def test_registry_build():
    s = load_settings(BACKEND / "config.example.toml")
    reg = ProviderRegistry(s)
    reg.build([(cfg("mock", "mock", delay=2), None), (cfg("off", "mock", enabled=False), None),
               (cfg("x", "comfy_local"), None), (cfg("y", "nope"), None)])
    assert [p.id for p in reg] == ["mock"]
    assert reg.get("mock").delay == 2
    assert "workflow" in reg.errors["x"] and "nope" in reg.errors["y"]
    with pytest.raises(KeyError, match="已停用"):
        reg.get("off")
    with pytest.raises(KeyError, match="已删除"):
        reg.get("gone")


def test_keystore(tmp_path):
    from app.keystore import SecretBox, hint

    box = SecretBox(tmp_path / "k" / "secret.key")
    enc = box.encrypt("sk-abcdef123456")
    assert "abcdef" not in enc and box.decrypt(enc) == "sk-abcdef123456"
    assert SecretBox(tmp_path / "other.key").decrypt(enc) is None   # 换了主密钥就解不开
    assert hint("sk-abcdef123456") == "3456"


def test_mime_and_probe(tmp_path):
    assert kind_of(guess_mime("a.MP4")) == "video"
    assert kind_of(guess_mime("a.webp")) == "image"
    assert kind_of(guess_mime("a.wav")) == "audio"
    assert kind_of(guess_mime("a.md")) == "doc"
    assert asyncio.run(probe(tmp_path / "missing.mp4")) == {}
