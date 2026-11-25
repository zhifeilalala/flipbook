from __future__ import annotations

from app.config import Settings
from app.storage.base import Storage, blob_key, derived_key
from app.storage.local_fs import LocalStorage


def make_storage(settings: Settings) -> Storage:
    if settings.storage.backend == "local":
        return LocalStorage(settings.resolve(settings.storage.root))
    raise ValueError(f"暂不支持的存储后端：{settings.storage.backend}（S3 在路线第 6 步实现）")


__all__ = ["Storage", "LocalStorage", "make_storage", "blob_key", "derived_key"]
