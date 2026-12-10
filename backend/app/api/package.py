"""导出剪辑素材包：选用的原始成片 + 时间线（XML / FCPXML）+ 字幕 + 镜头清单，给剪映 / Premiere / 达芬奇 / Final Cut 接着剪。

和粗剪导出（app.api.export，拼成一个 mp4）共用 Job（kind=export，payload.type=package）和
GET /exports/{job_id} 查进度。素材包写到后端所在电脑的一个文件夹里（时间线里是这个文件夹的绝对路径，
剪辑软件打开就能连上素材），可选再打一个 zip 供下载。
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.export import ExportOut, _finish
from app.api.schemas import JobOut
from app.db.models import Asset, Job, Project, Scene, Shot, Take
from app.domain.naming import clean
from app.state import AppState

router = APIRouter(tags=["export"])
log = logging.getLogger("flipbook.package")
_tasks: set[asyncio.Task] = set()


class PackageRequest(BaseModel):
    scene_id: str | None = None                 # 只导出这一场；不传就是全部
    gaps: Literal["skip", "hold"] = "skip"      # 没选用的镜头：时间线上跳过，或按分镜时长留空
    alternates: bool = False                    # 其他没选用的 Take 也拷进 素材/备选/
    zip: bool = True                            # 另外打一个 zip 供下载
    dest: str | None = None                     # 放到哪个文件夹（后端所在电脑）；不传用默认位置


class PackageDefaults(BaseModel):
    dest: str


def default_dest() -> Path:
    videos = Path.home() / "Videos"
    return (videos if videos.is_dir() else Path.home()) / "Flipbook导出"


@router.get("/export-package/defaults", response_model=PackageDefaults)
async def package_defaults():
    return PackageDefaults(dest=str(default_dest()))


async def collect(s: AsyncSession, state: AppState, project_id: str, scene_id: str | None, alternates: bool):
    from app.media.package import PackShot

    scenes = (await s.execute(select(Scene).where(Scene.project_id == project_id).order_by(Scene.order))).scalars().all()
    if scene_id:
        scenes = [sc for sc in scenes if sc.id == scene_id]
    if not scenes:
        return []
    shots = (await s.execute(select(Shot).where(Shot.scene_id.in_([sc.id for sc in scenes])).order_by(Shot.order))).scalars().all()
    rows = (await s.execute(
        select(Take, Asset).join(Asset, Asset.id == Take.output_asset_id)
        .where(Take.shot_id.in_([sh.id for sh in shots]), Asset.deleted_at.is_(None)).order_by(Take.number)
    )).all() if shots else []
    takes: dict[str, list[tuple[Take, Asset]]] = {}
    for t, a in rows:
        takes.setdefault(t.shot_id, []).append((t, a))
    by_scene: dict[str, list[Shot]] = {}
    for sh in shots:
        by_scene.setdefault(sh.scene_id, []).append(sh)

    def path(a: Asset) -> Path | None:
        return state.storage.local_path(a.storage_key)

    from app.domain.sources import SOURCES, borrowed_takes
    borrowed = await borrowed_takes(s, shots)

    out: list[PackShot] = []
    for sc in scenes:
        for sh in by_scene.get(sc.id, []):
            mine = takes.get(sh.id, [])
            sel = next(((t, a) for t, a in mine if t.id == sh.selected_take_id and a.kind in ("video", "image")), None)
            ps = PackShot(index=len(out) + 1, scene_code=sc.code, shot_code=sh.code, kind="missing",
                          shot_duration=sh.duration, description=sh.description or "", camera=sh.camera or "",
                          dialogue=list(sh.dialogue or []), sfx=sh.sfx or "", link=sh.link,
                          source=SOURCES.get(sh.source or "ai", sh.source or ""))
            if sel:
                t, a = sel
                ps.kind = a.kind
                ps.take_number, ps.src, ps.src_ext = t.number, path(a), Path(a.storage_key).suffix
                ps.src_duration, ps.width, ps.height = a.duration, a.width, a.height
                ps.trim_in, ps.trim_out = t.trim_in, t.trim_out
            elif sh.id in borrowed and borrowed[sh.id].asset.kind in ("video", "image"):
                b = borrowed[sh.id]
                ps.kind, ps.reuse_of = b.asset.kind, b.ref_label
                ps.take_number, ps.src, ps.src_ext = b.take.number, path(b.asset), Path(b.asset.storage_key).suffix
                ps.src_duration, ps.width, ps.height = b.asset.duration, b.asset.width, b.asset.height
                ps.trim_in, ps.trim_out = b.trim_in, b.trim_out
            if alternates:
                ps.alternates = [(t.number, p, Path(a.storage_key).suffix) for t, a in mine
                                 if t.id != sh.selected_take_id and a.kind in ("video", "image") and (p := path(a))]
            out.append(ps)
    return out


def _folder_name(project: str, scene_code: str | None) -> str:
    base = clean(project)[:40] or "项目"
    return f"{base}_剪辑素材{f'_第{clean(scene_code)}场' if scene_code else ''}_{datetime.now():%Y%m%d-%H%M}"


def _unique_dir(parent: Path, name: str) -> Path:
    p, n = parent / name, 2
    while p.exists() or p.with_suffix(".zip").exists():
        p, n = parent / f"{name}_{n}", n + 1
    return p


@router.post("/projects/{project_id}/export/package", response_model=ExportOut, status_code=202)
async def start_package(project_id: str, body: PackageRequest, s: AsyncSession = Depends(get_session),
                        state: AppState = Depends(get_state)):
    p = await s.get(Project, project_id)
    if p is None:
        raise not_found("项目")
    shots = await collect(s, state, project_id, body.scene_id, body.alternates)
    if not any(x.kind != "missing" for x in shots):
        raise bad_request("还没有选用的成片，先在镜头里「选用这条」", "nothing_to_export")
    dest = Path(body.dest.strip().strip('"')).expanduser() if body.dest and body.dest.strip() else default_dest()
    if not dest.is_absolute():
        raise bad_request("导出位置要写完整路径，比如 D:\\导出", "bad_dest")
    try:
        dest.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise bad_request(f"导出位置不能用：{e}", "bad_dest") from e
    scene = await s.get(Scene, body.scene_id) if body.scene_id else None
    folder = _unique_dir(dest, _folder_name(p.name, scene.code if scene else None))
    folder.mkdir()      # 先占住这个名字，同一分钟连点两次也不会写进同一个文件夹
    label = f"{p.name}{f' · 第 {scene.code} 场' if scene else ''}"
    job = Job(kind="export", status="running", progress=0.0,
              payload={"type": "package", "project_id": project_id, "scene_id": body.scene_id, "gaps": body.gaps,
                       "alternates": body.alternates, "zip": body.zip, "folder": str(folder), "label": label})
    s.add(job)
    await s.commit()
    task = asyncio.create_task(_run(state, job.id))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    state.bus.publish("job.updated", job_id=job.id, kind="export", status=job.status, progress=0.0)
    return ExportOut(job=JobOut.model_validate(job), folder=str(folder))


async def _run(state: AppState, job_id: str) -> None:
    from app.media.export import ExportError
    from app.media.package import build, zip_folder

    folder: Path | None = None
    zip_path: Path | None = None
    try:
        async with state.sessionmaker() as s:
            job = await s.get(Job, job_id)
            pl = dict(job.payload)
            project = await s.get(Project, pl["project_id"])
            shots = await collect(s, state, pl["project_id"], pl.get("scene_id"), pl.get("alternates", False))
            aspect = project.aspect if project else None
        folder = Path(pl["folder"])

        async def progress(x: float) -> bool:
            async with state.sessionmaker() as s2:
                j = await s2.get(Job, job_id)
                if j is None or j.status == "canceled":
                    return False
                j.progress = round(x, 3)
                await s2.commit()
            state.bus.publish("job.updated", job_id=job_id, kind="export", status="running", progress=round(x, 3))
            return True

        stats = await build(shots, folder, name=folder.name, aspect=aspect, gaps=pl.get("gaps", "skip"),
                            on_progress=(lambda x: progress(x * (0.85 if pl.get("zip") else 1.0))))
        if pl.get("zip"):
            zip_path = folder.with_suffix(".zip")
            await asyncio.to_thread(zip_folder, folder, zip_path)
            if not await progress(1.0):
                raise asyncio.CancelledError

        async with state.sessionmaker() as s:
            job = await s.get(Job, job_id)
            job.status, job.progress, job.error = "done", 1.0, None
            job.payload = {**pl, "stats": stats, "zip_path": str(zip_path) if zip_path else None}
            await s.commit()
        state.bus.publish("job.updated", job_id=job_id, kind="export", status="done", progress=1.0)
    except asyncio.CancelledError:
        _cleanup(folder, zip_path)
        await _finish(state, job_id, "canceled", None)
    except ExportError as e:
        _cleanup(folder, zip_path)
        await _finish(state, job_id, "failed", str(e))
    except Exception as e:  # noqa: BLE001
        log.exception("导出素材包失败")
        _cleanup(folder, zip_path)
        await _finish(state, job_id, "failed", f"导出失败：{e}")


def _cleanup(folder: Path | None, zip_path: Path | None) -> None:
    """失败 / 取消：删掉这次写了一半的文件夹和 zip（都是这次新建的）。"""
    if folder is not None and folder.exists():
        shutil.rmtree(folder, ignore_errors=True)
    if zip_path is not None:
        zip_path.unlink(missing_ok=True)


async def _package_job(s: AsyncSession, job_id: str) -> Job:
    job = await s.get(Job, job_id)
    if job is None or job.kind != "export" or job.payload.get("type") != "package":
        raise not_found("导出任务")
    return job


@router.get("/exports/{job_id}/download", include_in_schema=False)
async def download_package(job_id: str, s: AsyncSession = Depends(get_session)):
    job = await _package_job(s, job_id)
    zp = job.payload.get("zip_path")
    if job.status != "done" or not zp or not Path(zp).exists():
        raise not_found("zip 文件（可能已被移走或删除）")
    return FileResponse(zp, media_type="application/zip", filename=Path(zp).name)


@router.post("/exports/{job_id}/reveal", status_code=204)
async def reveal_package(job_id: str, s: AsyncSession = Depends(get_session)):
    """在后端所在电脑上打开导出的文件夹（资源管理器 / 访达）。"""
    job = await _package_job(s, job_id)
    folder = Path(job.payload.get("folder") or "")
    if job.status != "done" or not folder.is_dir():
        raise not_found("导出的文件夹（可能已被移走或删除）")
    try:
        if sys.platform == "win32":
            os.startfile(folder)  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])
    except OSError as e:
        raise bad_request(f"打不开文件夹：{e}") from e
    return Response(status_code=204)
