"""把适配器返回的 RemoteFile 下载到本地临时文件。"""
from __future__ import annotations

import shutil
import uuid
from pathlib import Path
from urllib.parse import unquote, urlparse
from urllib.request import url2pathname

from app.providers.base import ProviderError, RemoteFile
from app.net import net_client


async def download(remote: RemoteFile, tmp_dir: Path) -> Path:
    tmp_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(remote.filename).suffix
    dst = tmp_dir / f"{uuid.uuid4().hex}{suffix}"
    parsed = urlparse(remote.url)

    if parsed.scheme == "file":
        src = Path(url2pathname(unquote(parsed.path)))
        if parsed.netloc:  # Windows 上 file://server/share 这种写法
            src = Path(f"//{parsed.netloc}{unquote(parsed.path)}")
        shutil.copyfile(src, dst)
        return dst

    import httpx

    try:
        async with net_client(timeout=httpx.Timeout(30.0, read=300.0), follow_redirects=True) as c:
            async with c.stream("GET", remote.url, headers=remote.headers) as r:
                if r.status_code >= 400:
                    raise ProviderError(f"下载结果失败：HTTP {r.status_code}", retryable=r.status_code >= 500)
                with open(dst, "wb") as f:
                    async for chunk in r.aiter_bytes(1024 * 256):
                        f.write(chunk)
    except httpx.HTTPError as e:
        dst.unlink(missing_ok=True)
        raise ProviderError(f"下载结果失败：{e}") from e
    return dst
