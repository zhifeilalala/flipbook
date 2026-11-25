"""资产入库：算哈希 → 存储里没有就存 → 写 assets 表。"""
from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Asset
from app.media.probe import guess_mime, kind_of, probe
from app.storage import Storage, blob_key


def sha256_file(path: Path, chunk: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while data := f.read(chunk):
            h.update(data)
    return h.hexdigest()


async def ingest_file(
    session: AsyncSession,
    storage: Storage,
    src: Path,
    *,
    project_id: str | None,
    source: str = "upload",
    name: str | None = None,
    move: bool = False,
    reuse: bool = True,
) -> Asset:
    """把文件变成一个资产。reuse=True 时，同一项目里相同内容的上传直接复用已有资产。"""
    src = Path(src)
    digest = await asyncio.to_thread(sha256_file, src)
    mime = guess_mime(name or src.name)
    key = blob_key(digest, Path(name or src.name).suffix)

    if reuse:
        same_scope = Asset.project_id.is_(None) if project_id is None else Asset.project_id == project_id
        existing = (await session.execute(
            select(Asset).where(Asset.hash == digest, same_scope, Asset.deleted_at.is_(None))
        )).scalars().first()
        if existing:
            if move:
                src.unlink(missing_ok=True)
            return existing

    size = src.stat().st_size
    info = await probe(src) if kind_of(mime) in ("image", "video", "audio") else {}
    await storage.put_file(key, src, move=move)
    if kind_of(mime) == "video":
        from app.media.thumbs import ensure_video_thumb

        await ensure_video_thumb(storage, digest, storage.local_path(key))
    asset = Asset(
        project_id=project_id,
        hash=digest,
        storage_key=key,
        kind=kind_of(mime),
        mime=mime,
        size=size,
        width=info.get("width"),
        height=info.get("height"),
        duration=info.get("duration"),
        source=source,
        name=name or src.name,
    )
    session.add(asset)
    await session.flush()
    return asset
