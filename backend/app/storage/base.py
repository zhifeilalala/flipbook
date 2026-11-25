"""存储后端接口。本地目录和 S3 各实现一遍，上层代码只认这个接口。"""
from __future__ import annotations

from pathlib import Path
from typing import Protocol


class Storage(Protocol):
    async def put_file(self, key: str, src: Path, *, move: bool = False) -> None:
        """把一个本地文件存到 key。move=True 时允许直接移动（省一次复制）。"""

    async def exists(self, key: str) -> bool: ...

    async def delete(self, key: str) -> None: ...

    def url(self, key: str) -> str:
        """给客户端用的地址。本地=后端代理地址；S3=签名链接。"""

    def local_path(self, key: str) -> Path | None:
        """只有本地实现返回真实路径（ffmpeg、上传参考图时用）。"""


def blob_key(sha256: str, ext: str) -> str:
    ext = ext.lower().lstrip(".")
    suffix = f".{ext}" if ext else ""
    return f"blobs/{sha256[:2]}/{sha256[2:4]}/{sha256}{suffix}"


def derived_key(sha256: str, name: str) -> str:
    return f"derived/{sha256[:2]}/{sha256[2:4]}/{sha256}/{name}"
