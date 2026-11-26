"""生图接口：发起生成、按用途查历史。结果都在素材库里，放到哪由界面再调各自的接口。"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.assets import asset_out
from app.api.deps import bad_request, get_session, get_state
from app.api.schemas import AssetOut
from app.db.models import Asset, Job
from app.domain.generation import GenerationError
from app.domain.imagegen import enqueue_images, fill_entities, fill_shots
from app.state import AppState

router = APIRouter(tags=["images"])


class Target(BaseModel):
    type: Literal["shot", "entity"]
    shot_id: str | None = None
    slot: Literal["first", "last", "ref"] | None = None
    entity_id: str | None = None


class ImageGenIn(BaseModel):
    provider: str
    prompt: str
    project_id: str | None = None
    refs: list[str] = Field(default_factory=list)   # ["asset:<id>" | "entity:<id>"]，按顺序就是 图1、图2…
    target: Target | None = None
    count: int = 1
    negative: str | None = None
    aspect: str | None = None
    seed: int | None = None
    extra: dict[str, Any] = Field(default_factory=dict)


class ImageJobOut(BaseModel):
    id: str
    provider: str | None
    status: str
    progress: float | None
    error: str | None
    prompt: str
    aspect: str | None
    seed: int | None
    target_key: str
    created_at: datetime
    outputs: list[AssetOut] = Field(default_factory=list)


async def _out(s: AsyncSession, state: AppState, jobs: list[Job]) -> list[ImageJobOut]:
    ids = [aid for j in jobs for aid in (j.payload.get("output_asset_ids") or [])]
    assets = {a.id: a for a in (await s.execute(select(Asset).where(Asset.id.in_(ids)))).scalars().all()} if ids else {}
    out = []
    for j in jobs:
        p = j.payload.get("params") or {}
        outs = [assets[a] for a in (j.payload.get("output_asset_ids") or []) if a in assets and not assets[a].deleted_at]
        out.append(ImageJobOut(
            id=j.id, provider=j.provider, status=j.status, progress=j.progress,
            error=(j.error or {}).get("message"), prompt=p.get("prompt_raw") or p.get("prompt") or "",
            aspect=p.get("aspect"), seed=p.get("seed"), target_key=j.payload.get("target_key") or "library",
            created_at=j.created_at, outputs=[asset_out(a, state) for a in outs],
        ))
    return out


@router.post("/images/generate", response_model=list[ImageJobOut], status_code=202)
async def generate_images(body: ImageGenIn, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    try:
        jobs = await enqueue_images(
            s, state.registry, provider_id=body.provider, prompt=body.prompt, project_id=body.project_id,
            refs=body.refs, target=body.target.model_dump(exclude_none=True) if body.target else None,
            count=body.count, negative=body.negative or None, aspect=body.aspect, seed=body.seed, extra=body.extra,
        )
    except GenerationError as e:
        raise bad_request(str(e), "generation_rejected") from e
    await s.commit()
    for j in jobs:
        state.bus.publish("job.created", job_id=j.id, kind="image", target_key=j.payload["target_key"])
    return await _out(s, state, jobs)


class FillIn(BaseModel):
    provider: str
    project_id: str | None = None
    entity_ids: list[str]


@router.post("/images/fill-entities", status_code=202)
async def fill(body: FillIn, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """一键补图：没图的设定各出 1 张，完成后自动放进设定。"""
    try:
        jobs, skipped = await fill_entities(s, state.registry, provider_id=body.provider, project_id=body.project_id,
                                            entity_ids=body.entity_ids)
    except GenerationError as e:
        raise bad_request(str(e), "generation_rejected") from e
    await s.commit()
    for j in jobs:
        state.bus.publish("job.created", job_id=j.id, kind="image", target_key=j.payload["target_key"])
    return {"queued": len(jobs), "skipped": skipped}


class FillShotsIn(BaseModel):
    provider: str
    shot_ids: list[str]


@router.post("/images/fill-shots", status_code=202)
async def fill_shot_refs(body: FillShotsIn, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """一键补参考：没有参考的镜头各按画面提示词出 1 张，完成后自动放进镜头参考图。"""
    try:
        jobs, skipped = await fill_shots(s, state.registry, provider_id=body.provider, shot_ids=body.shot_ids)
    except GenerationError as e:
        raise bad_request(str(e), "generation_rejected") from e
    await s.commit()
    for j in jobs:
        state.bus.publish("job.created", job_id=j.id, kind="image", target_key=j.payload["target_key"])
    return {"queued": len(jobs), "skipped": skipped}


@router.get("/images/jobs", response_model=list[ImageJobOut])
async def image_jobs(target_key: str | None = None, project_id: str | None = None, provider: str | None = None,
                     limit: int = 40, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """生图历史，新的在前。target_key 是弹窗的用途（shot:<id>:first / entity:<id> / library）。"""
    stmt = select(Job).where(Job.kind == "image")
    if provider:
        stmt = stmt.where(Job.provider == provider)
    # payload 是 JSON，SQLite / Postgres 写法不同，这里多取一些在 Python 里筛
    rows = (await s.execute(stmt.order_by(Job.created_at.desc()).limit(1000))).scalars().all()
    picked = [j for j in rows
              if (target_key is None or j.payload.get("target_key") == target_key)
              and (project_id is None or j.payload.get("project_id") == project_id)
              and j.status != "canceled"][: min(limit, 200)]
    return await _out(s, state, picked)
