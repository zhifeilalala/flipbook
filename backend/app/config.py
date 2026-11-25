"""读取 config.toml。路径都相对于配置文件所在目录解析。"""
from __future__ import annotations

import os
import tomllib
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

BACKEND_DIR = Path(__file__).resolve().parent.parent


class ServerConfig(BaseModel):
    host: str = "127.0.0.1"
    port: int = 8700
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173"])


class DatabaseConfig(BaseModel):
    url: str = "sqlite+aiosqlite:///./data/flipbook.db"


class StorageConfig(BaseModel):
    backend: str = "local"
    root: str = "./data/storage"


class WorkerConfig(BaseModel):
    poll_interval: float = 3.0
    max_attempts: int = 3


class ProviderConfig(BaseModel):
    """一个模型连接。adapter 之外的字段原样交给对应适配器。"""

    model_config = ConfigDict(extra="allow")

    id: str
    adapter: str
    name: str = ""
    enabled: bool = True

    def settings(self) -> dict[str, Any]:
        return dict(self.model_extra or {})


class Settings(BaseModel):
    server: ServerConfig = ServerConfig()
    database: DatabaseConfig = DatabaseConfig()
    storage: StorageConfig = StorageConfig()
    worker: WorkerConfig = WorkerConfig()
    providers: list[ProviderConfig] = Field(default_factory=list)

    base_dir: Path = BACKEND_DIR

    def resolve(self, p: str | Path) -> Path:
        p = Path(p)
        return p if p.is_absolute() else (self.base_dir / p).resolve()

    @property
    def workflows_dir(self) -> Path:
        return self.base_dir / "workflows"

    @property
    def database_url(self) -> str:
        url = self.database.url
        # 让 sqlite 的相对路径相对于 backend 目录
        prefix = "sqlite+aiosqlite:///"
        if url.startswith(prefix) and not url.startswith(prefix + "/"):
            rel = url[len(prefix):]
            if not Path(rel).is_absolute():
                path = self.resolve(rel)
                path.parent.mkdir(parents=True, exist_ok=True)
                return prefix + path.as_posix()
        return url


def load_settings(path: str | Path | None = None) -> Settings:
    path = Path(path or os.environ.get("FLIPBOOK_CONFIG") or BACKEND_DIR / "config.toml")
    if not path.exists():
        example = BACKEND_DIR / "config.example.toml"
        if path.name == "config.toml" and example.exists():
            path = example
        else:
            raise FileNotFoundError(f"找不到配置文件：{path}")
    with path.open("rb") as f:
        data = tomllib.load(f)
    settings = Settings.model_validate(data)
    settings.base_dir = path.resolve().parent
    return settings


@lru_cache
def get_settings() -> Settings:
    return load_settings()
