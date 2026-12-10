from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import JobOut, ProviderOut
from app.db.models import Job, Project, Scene, Shot, Take, now
from app.state import AppState

router = APIRouter(tags=["jobs"])


@router.get("/jobs", response_model=list[JobOut])
async def list_jobs(status: str | None = None, limit: int = 100, s: AsyncSession = Depends(get_session)):
    stmt = select(Job)
    if status:
        stmt = stmt.where(Job.status.in_(status.split(",")))
    jobs = (await s.execute(stmt.order_by(Job.created_at.desc()).limit(min(limit, 500)))).scalars().all()
    # 队列里不再显示：手动清掉的失败任务
    jobs = [j for j in jobs if not (j.status == "failed" and j.payload.get("dismissed"))]
    take_ids = [j.payload.get("take_id") for j in jobs if j.payload.get("take_id")]
    info = {row[0]: row[1:] for row in (await s.execute(
        select(Take.id, Take.number, Shot.id, Shot.code, Scene.code, Project.id, Project.name, Shot.selected_take_id)
        .join(Shot, Shot.id == Take.shot_id).join(Scene, Scene.id == Shot.scene_id)
        .join(Project, Project.id == Scene.project_id).where(Take.id.in_(take_ids))
    )).all()} if take_ids else {}
    out = []
    for j in jobs:
        item = JobOut.model_validate(j)
        row = info.get(j.payload.get("take_id"))
        if row and j.status == "failed" and row[-1]:
            continue    # 这个镜头已经选用了别的成片，失败的那条不用再提醒
        if row:
            number, shot_id, shot_code, scene_code, project_id, project_name, _ = row
            item.label = f"{project_name} · {scene_code} / {shot_code} · T{number}"
            item.project_id, item.shot_id = project_id, shot_id
        elif j.kind == "export":
            what = "导出剪辑素材" if j.payload.get("type") == "package" else "导出粗剪"
            item.label = f"{what} · {j.payload.get('label') or ''}".rstrip(" ·")
            item.project_id = j.payload.get("project_id")
        elif j.kind == "edit":
            item.label = f"剪辑出片 · {j.payload.get('label') or ''}".rstrip(" ·")
        elif j.kind == "image":
            item.label = f"生图 · {j.payload.get('label') or ''}".rstrip(" ·")
            item.project_id = j.payload.get("project_id")
        out.append(item)
    return out


@router.post("/jobs/{job_id}/cancel", response_model=JobOut)
async def cancel_job(job_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    job = await s.get(Job, job_id)
    if job is None:
        raise not_found("任务")
    if job.status not in ("queued", "running"):
        raise bad_request("任务已经结束")
    if job.external_id and job.provider:
        try:
            await state.registry.get(job.provider).cancel(job.external_id)
        except Exception:  # noqa: BLE001 —— 取消失败也在本地标记取消
            pass
    job.status = "canceled"
    take = (await s.get(Take, job.payload["take_id"]) if job.payload.get("take_id") else None)
    if take:
        take.status = "canceled"
    await s.commit()
    state.bus.publish("job.canceled", job_id=job.id, kind=job.kind, take_id=take.id if take else None,
                      target_key=job.payload.get("target_key"))
    return job


@router.post("/jobs/{job_id}/dismiss", status_code=204)
async def dismiss_job(job_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """失败的任务不想再看到：从首页生成队列里清掉。Take 还在镜头里，那边照样能重试或删除。"""
    job = await s.get(Job, job_id)
    if job is None:
        raise not_found("任务")
    if job.status != "failed":
        raise bad_request("只有失败的任务可以清掉")
    job.payload = {**job.payload, "dismissed": True}
    await s.commit()
    state.bus.publish("job.progress", job_id=job.id, kind=job.kind, status=job.status)


@router.post("/jobs/dismiss-failed")
async def dismiss_failed(s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """一次清掉队列里所有失败的任务。"""
    jobs = (await s.execute(select(Job).where(Job.status == "failed"))).scalars().all()
    n = 0
    for job in jobs:
        if not job.payload.get("dismissed"):
            job.payload = {**job.payload, "dismissed": True}
            n += 1
    await s.commit()
    state.bus.publish("job.progress", kind="dismiss")
    return {"dismissed": n}


@router.post("/jobs/{job_id}/retry", response_model=JobOut)
async def retry_job(job_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    job = await s.get(Job, job_id)
    if job is None:
        raise not_found("任务")
    if job.status not in ("failed", "canceled"):
        raise bad_request("只有失败或取消的任务可以重试")
    if job.kind == "edit":
        raise bad_request("剪辑出片请到剪辑台重新出片")
    job.status, job.external_id, job.attempts, job.error, job.progress, job.next_check_at = (
        "queued", None, 0, None, None, None)
    if job.payload.get("dismissed"):
        job.payload = {k: v for k, v in job.payload.items() if k != "dismissed"}
    take = (await s.get(Take, job.payload["take_id"]) if job.payload.get("take_id") else None)
    # 重试算一次新的尝试：「已等多久」从现在重新数，不然会带上上一次失败前的时间
    started = now()
    job.created_at = started
    if take:
        take.status = "queued"
        take.created_at = started
    await s.commit()
    state.bus.publish("job.progress", job_id=job.id, kind=job.kind, status=job.status, take_id=take.id if take else None,
                      target_key=job.payload.get("target_key"))
    return job


@router.get("/providers", response_model=list[ProviderOut])
async def list_providers(state: AppState = Depends(get_state)):
    async def one(p):
        try:
            h = await asyncio.wait_for(p.health(), timeout=8)
        except Exception as e:  # noqa: BLE001
            h = type("H", (), {"ok": False, "message": f"检查失败：{e}"})()
        caps = p.capabilities().model_dump(mode="json")
        return ProviderOut(id=p.id, name=p.name, ok=h.ok, message=h.message, capabilities=caps)

    out = list(await asyncio.gather(*(one(p) for p in state.registry)))
    for pid, err in state.registry.errors.items():
        out.append(ProviderOut(id=pid, name=pid, ok=False, message=err))
    return out


@router.websocket("/events")
async def events(ws: WebSocket):
    state: AppState = ws.app.state.fb
    await ws.accept()
    q = state.bus.subscribe()
    try:
        while True:
            event = await q.get()
            await ws.send_json(event)
    except WebSocketDisconnect:
        pass
    finally:
        state.bus.unsubscribe(q)
