from __future__ import annotations

import asyncio
import shutil
import time
from pathlib import Path


def _retry_locked(fn, *args, soft: bool = False, tries: int = 12, **kwargs):
    """Windows 上刚下载 / 刚写完的文件，杀毒软件或索引服务会短暂占着（WinError 32，PermissionError），
    搬 / 改名会失败。等一会儿再试，最多约 10 秒；soft=True 时（比如清理临时文件）最后失败也不抛。"""
    for i in range(tries):
        try:
            return fn(*args, **kwargs)
        except PermissionError:
            if i == tries - 1:
                if soft:
                    return None
                raise
            time.sleep(min(0.2 * (i + 1), 1.2))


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
                    _retry_locked(Path(src).unlink, missing_ok=True, soft=True)
                return
            tmp = dst.with_name(dst.name + ".part")
            if move:
                _retry_locked(shutil.move, str(src), tmp)
            else:
                _retry_locked(shutil.copyfile, src, tmp)
            _retry_locked(tmp.replace, dst)

        await asyncio.to_thread(_do)

    async def exists(self, key: str) -> bool:
        return await asyncio.to_thread(self._path(key).exists)

    async def delete(self, key: str) -> None:
        await asyncio.to_thread(self._path(key).unlink, True)

    def url(self, key: str) -> str:
        return f"{self.url_prefix}/{key}"

    def local_path(self, key: str) -> Path | None:
        return self._path(key)
