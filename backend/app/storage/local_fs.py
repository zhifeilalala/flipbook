from __future__ import annotations

import asyncio
import shutil
from pathlib import Path


class LocalStorage:
    def __init__(self, root: Path, url_prefix: str = "/api/v1/files"):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.url_prefix = url_prefix.rstrip("/")

    def _path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if self.root.resolve() not in p.parents and p != self.root.resolve():
            raise ValueError(f"非法的存储 key：{key}")
        return p

    async def put_file(self, key: str, src: Path, *, move: bool = False) -> None:
        dst = self._path(key)

        def _do() -> None:
            dst.parent.mkdir(parents=True, exist_ok=True)
            if dst.exists():
                if move:
                    Path(src).unlink(missing_ok=True)
                return
            tmp = dst.with_name(dst.name + ".part")
            if move:
                shutil.move(str(src), tmp)
            else:
                shutil.copyfile(src, tmp)
            tmp.replace(dst)

        await asyncio.to_thread(_do)

    async def exists(self, key: str) -> bool:
        return await asyncio.to_thread(self._path(key).exists)

    async def delete(self, key: str) -> None:
        await asyncio.to_thread(self._path(key).unlink, True)

    def url(self, key: str) -> str:
        return f"{self.url_prefix}/{key}"

    def local_path(self, key: str) -> Path | None:
        return self._path(key)
