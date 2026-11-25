"""素材文件名：带上场号和镜头号，同一项目里不重名，导出到一个文件夹也不会互相覆盖。

生成的视频：0-1-S01_T1.mp4（第 0-1 场 / S01 镜头 / 第 1 条 Take）
截的帧：    0-1-S01_T1_尾帧.png、0-1-S01_T1_3.53s.png
还撞名（比如两场用了同一个场号）就在后面加 _2、_3。
"""
from __future__ import annotations

import re
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Asset, Scene, Shot, Take

_BAD = re.compile(r'[\\/:*?"<>|\s]+')   # Windows 文件名不允许的字符，连同空白一起换成 _


def clean(part: str) -> str:
    return _BAD.sub("_", part).strip("._")


async def take_label(s: AsyncSession, take: Take | None) -> str:
    """0-1-S01_T1；场号 / 镜头号缺了就省掉那一段。"""
    if take is None:
        return "output"
    shot = await s.get(Shot, take.shot_id)
    scene = await s.get(Scene, shot.scene_id) if shot else None
    parts = [clean(x) for x in (scene.code if scene else "", shot.code if shot else "") if x and clean(x)]
    return f"{'-'.join(parts)}_T{take.number}" if parts else f"T{take.number}"


async def unique_name(s: AsyncSession, project_id: str | None, name: str, *, exclude_id: str | None = None) -> str:
    """同一项目（或全局）里已经有这个名字就加 _2、_3…"""
    p = Path(name)
    stem, ext = p.stem, p.suffix
    scope = Asset.project_id.is_(None) if project_id is None else Asset.project_id == project_id
    stmt = select(Asset.name).where(scope, Asset.deleted_at.is_(None), Asset.name.like(f"{stem}%{ext}"))
    if exclude_id:
        stmt = stmt.where(Asset.id != exclude_id)
    taken = set((await s.execute(stmt)).scalars().all())
    if name not in taken:
        return name
    n = 2
    while f"{stem}_{n}{ext}" in taken:
        n += 1
    return f"{stem}_{n}{ext}"


_OLD = re.compile(r"^(T\d+|output)(\.\w+)?$")


async def backfill_generated_names(s: AsyncSession) -> int:
    """老版本生成的成片都叫 T1.mp4，改成带场号镜头号的名字。用户自己改过的名字不动。"""
    rows = (await s.execute(
        select(Asset, Take).join(Take, Take.output_asset_id == Asset.id)
        .where(Asset.source == "generated", Asset.deleted_at.is_(None))
    )).all()
    n = 0
    for a, t in rows:
        m = _OLD.match(a.name or "")
        if not m:
            continue
        ext = m.group(2) or Path(a.storage_key).suffix
        a.name = await unique_name(s, a.project_id, f"{await take_label(s, t)}{ext}", exclude_id=a.id)
        await s.flush()
        n += 1
    return n
