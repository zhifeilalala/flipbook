"""粗剪导出：按镜头顺序把选用的成片（含入点出点）拼成一个 mp4，存进本项目素材库。

在后台跑，进度记在 Job（kind=export）上；前端轮询 GET /exports/{job_id}。
"""
from __future__ import annotations

import asyncio
import logging
import re
import shutil
import tempfile
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.assets import asset_out
from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import AssetOut, JobOut
from app.db.models import Asset, Job, Project, Scene, Shot, Take
from app.state import AppState

router = APIRouter(tags=["export"])
log = logging.getLogger("flipbook.export")
_tasks: set[asyncio.Task] = set()     # 拿住引用，别被回收


class ExportRequest(BaseModel):
    scene_id: str | None = None                 # 只导出这一场；不传就是全部
    gaps: Literal["skip", "hold"] = "skip"      # 没选用的镜头：跳过，或按分镜时长放黑场


class ExportOut(BaseModel):
    job: JobOut
    asset: AssetOut | None = None             # 粗剪 mp4：存进素材库的那个文件
    folder: str | None = None                 # 剪辑素材包：导出到的文件夹（后端所在电脑）
    download_url: str | None = None           # 剪辑素材包：zip 下载地址
    stats: dict | None = None                 # 剪辑素材包：几段、几个没选用、尺寸帧率时长


async def collect(s: AsyncSession, project_id: str, scene_id: str | None, gaps: str):
    """跟粗剪页一样的顺序和规则，返回 [(kind, 时长, 文件路径或 None, 入点)]。"""
    from app.media.export import Segment

    scenes = (await s.execute(select(Scene).where(Scene.project_id == project_id).order_by(Scene.order))).scalars().all()
    if scene_id:
        scenes = [sc for sc in scenes if sc.id == scene_id]
    rows = (await s.execute(
        select(Shot, Take, Asset).outerjoin(Take, Take.id == Shot.selected_take_id)
        .outerjoin(Asset, Asset.id == Take.output_asset_id)
        .where(Shot.scene_id.in_([sc.id for sc in scenes])).order_by(Shot.order)
    )).all() if scenes else []
    from app.domain.sources import borrowed_takes
    borrowed = await borrowed_takes(s, [sh for sh, _, _ in rows])
    by_scene: dict[str, list] = {}
    for sh, t, a in rows:
        if a is None and sh.id in borrowed:      # 复用镜头：借原镜头选用的那条，按复用的截取
            b = borrowed[sh.id]
            t, a = SimpleNamespace(trim_in=b.trim_in, trim_out=b.trim_out), b.asset
        by_scene.setdefault(sh.scene_id, []).append((sh, t, a))
    out: list[tuple[Segment, str]] = []      # (段, 存储 key 或空)
    for sc in scenes:
        for sh, t, a in by_scene.get(sc.id, []):
            if a is not None and a.kind == "video":
                full = a.duration or sh.duration or 5
                tin = min(t.trim_in or 0.0, full)
                tout = min(t.trim_out if t.trim_out is not None else full, full)
                out.append((Segment("video", max(0.1, tout - tin), tin=tin), a.storage_key))
            elif a is not None and a.kind == "image":
                out.append((Segment("image", sh.duration or 3), a.storage_key))
            elif gaps == "hold":
                out.append((Segment("black", sh.duration or 3), ""))
    return out


@router.post("/projects/{project_id}/export", response_model=ExportOut, status_code=202)
async def start_export(project_id: str, body: ExportRequest, s: AsyncSession = Depends(get_session),
                       state: AppState = Depends(get_state)):
    p = await s.get(Project, project_id)
    if p is None:
        raise not_found("项目")
    segs = await collect(s, project_id, body.scene_id, body.gaps)
    if not any(seg.kind != "black" for seg, _ in segs):
        raise bad_request("还没有选用的成片，先在镜头里「选用这条」", "nothing_to_export")
    scene = await s.get(Scene, body.scene_id) if body.scene_id else None
    label = f"{p.name}{f' · 第 {scene.code} 场' if scene else ''}"
    job = Job(kind="export", status="running", progress=0.0,
              payload={"project_id": project_id, "scene_id": body.scene_id, "gaps": body.gaps, "label": label,
                       "segments": len(segs)})
    s.add(job)
    await s.commit()
    task = asyncio.create_task(_run(state, job.id))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    state.bus.publish("job.updated", job_id=job.id, kind="export", status=job.status, progress=0.0)
    return ExportOut(job=JobOut.model_validate(job))


@router.get("/exports/{job_id}", response_model=ExportOut)
async def get_export(job_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    job = await s.get(Job, job_id)
    if job is None or job.kind != "export":
        raise not_found("导出任务")
    pl = job.payload
    if pl.get("type") == "package":
        zp = pl.get("zip_path")
        return ExportOut(job=JobOut.model_validate(job), folder=pl.get("folder"), stats=pl.get("stats"),
                         download_url=f"/api/v1/exports/{job.id}/download" if zp and Path(zp).exists() else None)
    aid = pl.get("asset_id")
    asset = await s.get(Asset, aid) if aid else None
    return ExportOut(job=JobOut.model_validate(job), asset=asset_out(asset, state) if asset else None)


def _file_name(project: str, scene_code: str | None) -> str:
    base = re.sub(r'[\\/:*?"<>|\s]+', "_", project).strip("._")[:40] or "粗剪"
    return f"{base}_粗剪{f'_第{scene_code}场' if scene_code else ''}_{datetime.now():%Y%m%d-%H%M}.mp4"


async def _run(state: AppState, job_id: str) -> None:
    from app.domain.assets import ingest_file
    from app.domain.naming import unique_name
    from app.media.export import ExportError, render

    work = Path(tempfile.mkdtemp(prefix="flipbook-export-"))
    try:
        async with state.sessionmaker() as s:
            job = await s.get(Job, job_id)
            pl = dict(job.payload)
            project = await s.get(Project, pl["project_id"])
            scene = await s.get(Scene, pl["scene_id"]) if pl.get("scene_id") else None
            segs = []
            for seg, key in await collect(s, pl["project_id"], pl.get("scene_id"), pl.get("gaps", "skip")):
                if key:
                    seg.path = state.storage.local_path(key)
                segs.append(seg)
            aspect = project.aspect if project else None

        async def progress(x: float) -> bool:
            async with state.sessionmaker() as s2:
                j = await s2.get(Job, job_id)
                if j is None or j.status == "canceled":
                    return False
                j.progress = round(x, 3)
                await s2.commit()
            state.bus.publish("job.updated", job_id=job_id, kind="export", status="running", progress=round(x, 3))
            return True

        out = work / "out.mp4"
        await render(segs, out, work / "parts", aspect=aspect, on_progress=progress)

        async with state.sessionmaker() as s:
            name = await unique_name(s, pl["project_id"], _file_name(project.name if project else "", scene.code if scene else None))
            asset = await ingest_file(s, state.storage, out, project_id=pl["project_id"], source="export",
                                      name=name, move=True, reuse=False)
            job = await s.get(Job, job_id)
            job.status, job.progress, job.error = "done", 1.0, None
            job.payload = {**pl, "asset_id": asset.id}
            await s.commit()
        state.bus.publish("job.updated", job_id=job_id, kind="export", status="done", progress=1.0)
        state.bus.publish("asset.ready", asset_id=asset.id)
    except asyncio.CancelledError:
        await _finish(state, job_id, "canceled", None)
    except ExportError as e:
        await _finish(state, job_id, "failed", str(e))
    except Exception as e:  # noqa: BLE001
        log.exception("导出失败")
        await _finish(state, job_id, "failed", f"导出失败：{e}")
    finally:
        shutil.rmtree(work, ignore_errors=True)


async def _finish(state: AppState, job_id: str, status: str, message: str | None) -> None:
    async with state.sessionmaker() as s:
        job = await s.get(Job, job_id)
        if job is not None:
            job.status = status
            job.error = {"message": message} if message else None
            await s.commit()
    state.bus.publish("job.updated", job_id=job_id, kind="export", status=status)


async def mark_interrupted(state: AppState) -> None:
    """后端重启时还标着「进行中」的导出已经断了，标成失败。"""
    async with state.sessionmaker() as s:
        for j in (await s.execute(select(Job).where(Job.kind == "export", Job.status == "running"))).scalars().all():
            j.status = "failed"
            j.error = {"message": "后端重启，导出中断了，请重新导出"}
        await s.commit()
