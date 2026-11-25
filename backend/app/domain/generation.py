"""发起生成：校验能力 → 快照槽位 → 为每条 Take 建一个 job。"""
from __future__ import annotations

import random
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Asset, Entity, EntityAsset, Job, Shot, ShotInput, Take
from app.domain.mentions import normalize_slots, resolve_mentions
from app.providers.base import Capabilities, GenRequest, ResolvedInput
from app.providers.registry import ProviderRegistry
from app.storage import Storage


class GenerationError(ValueError):
    pass


async def snapshot_slots(
    session: AsyncSession,
    shot_id: str,
    step_kind: str,
    explicit: dict[str, list[str]] | None,
) -> dict[str, list[dict[str, Any]]]:
    """把槽位内容解析成具体文件，并以 dict 形式快照下来（写进 Take.params）。

    explicit：{"first_frame": [asset_id, ...]}，直接指定；不传就用镜头上保存的槽位。
    设定（entity）会展开成它的图片：比如角色展开成正面、侧面……
    """
    refs: list[tuple[str, str | None, str | None]] = []  # (slot, asset_id, entity_id)
    if explicit is not None:
        for slot, ids in explicit.items():
            for ref in ids:
                typ, _, rid = ref.partition(":") if ":" in ref else ("asset", "", ref)
                refs.append((slot, None, rid) if typ == "entity" else (slot, rid, None))
    else:
        rows = (await session.execute(
            select(ShotInput).where(ShotInput.shot_id == shot_id, ShotInput.step_kind == step_kind)
            .order_by(ShotInput.slot, ShotInput.order)
        )).scalars().all()
        refs = [(r.slot, r.asset_id, r.entity_id) for r in rows]

    out: dict[str, list[dict[str, Any]]] = {}
    for slot, asset_id, entity_id in refs:
        if asset_id:
            a = await session.get(Asset, asset_id)
            if a is None:
                raise GenerationError(f"找不到资产 {asset_id}")
            out.setdefault(slot, []).append(_asset_snapshot(a))
        elif entity_id:
            ent = await session.get(Entity, entity_id)
            if ent is None:
                raise GenerationError(f"找不到设定 {entity_id}")
            rows = (await session.execute(
                select(EntityAsset, Asset).join(Asset, Asset.id == EntityAsset.asset_id)
                .where(EntityAsset.entity_id == entity_id, Asset.kind == "image", Asset.deleted_at.is_(None))
                .order_by(EntityAsset.order)
            )).all()
            if not rows:
                raise GenerationError(f"设定「{ent.name}」还没有图片，先在素材库里给它加图")
            for ea, a in rows:
                snap = _asset_snapshot(a, entity_id=entity_id, role=ea.role)
                snap["entity_name"] = ent.name
                snap["entity_version"] = ent.version
                out.setdefault(slot, []).append(snap)
    return out


def _asset_snapshot(a: Asset, *, entity_id: str | None = None, role: str | None = None) -> dict[str, Any]:
    return {"asset_id": a.id, "entity_id": entity_id, "role": role, "storage_key": a.storage_key,
            "mime": a.mime, "name": a.name, "hash": a.hash}


def check_capabilities(caps: Capabilities, step_kind: str, slots: dict[str, list], duration: float | None,
                       aspect: str | None) -> None:
    if step_kind not in caps.step_kinds:
        raise GenerationError(f"这个模型不支持「{step_kind}」步骤")
    for slot, items in slots.items():
        if not items:
            continue
        cap = caps.slots.get(slot, 0)
        if cap == 0:
            raise GenerationError(f"这个模型不支持槽位「{slot}」")
        if len(items) > cap:
            raise GenerationError(f"槽位「{slot}」最多 {cap} 个，现在有 {len(items)} 个")
    if duration and caps.durations and duration not in caps.durations:
        raise GenerationError(f"这个模型支持的时长：{caps.durations}")
    if aspect and caps.aspects and aspect not in caps.aspects:
        raise GenerationError(f"这个模型支持的画幅：{caps.aspects}")


async def enqueue_generation(
    session: AsyncSession,
    registry: ProviderRegistry,
    shot: Shot,
    *,
    provider_id: str,
    count: int = 1,
    step_kind: str = "video",
    prompt: str | None = None,
    negative: str | None = None,
    duration: float | None = None,
    aspect: str | None = None,
    seed: int | None = None,
    slots: dict[str, list[str]] | None = None,
    extra: dict[str, Any] | None = None,
    mode: str | None = None,
) -> list[Take]:
    try:
        provider = registry.get(provider_id)
    except KeyError as e:
        raise GenerationError(str(e)) from e
    if not 1 <= count <= 16:
        raise GenerationError("一次生成 1 到 16 条")

    caps = provider.capabilities()
    snap = normalize_slots(await snapshot_slots(session, shot.id, step_kind, slots), caps)
    duration = duration or shot.duration
    check_capabilities(caps, step_kind, snap, duration, aspect)
    for need in caps.requires:
        if not snap.get(need):
            what = {"reference": "至少 1 张参考图", "first_frame": "首帧", "last_frame": "尾帧"}.get(need, need)
            raise GenerationError(f"这个模型需要{what}")

    prompt_raw = prompt if prompt is not None else (shot.prompt or shot.description)
    if not prompt_raw or not prompt_raw.strip():
        raise GenerationError("提示词为空：请填写镜头的提示词或描述")
    prompt = resolve_mentions(prompt_raw, snap)

    last = (await session.execute(select(func.max(Take.number)).where(Take.shot_id == shot.id))).scalar() or 0
    spec = getattr(provider, "spec", None)
    workflow_version = f"{spec.id}@{spec.version}" if spec else None

    takes: list[Take] = []
    for i in range(count):
        take_seed = (seed + i) if seed is not None else random.randint(0, 2**31 - 1)
        params = {
            "step_kind": step_kind, "mode": mode, "prompt": prompt, "prompt_raw": prompt_raw,
            "negative": negative, "duration": duration,
            "aspect": aspect, "seed": take_seed, "slots": snap, "extra": extra or {},
        }
        take = Take(shot_id=shot.id, number=last + i + 1, step_kind=step_kind, provider=provider_id,
                    workflow_version=workflow_version, params=params, seed=take_seed, status="queued")
        session.add(take)
        await session.flush()
        job = Job(kind="generate", provider=provider_id, payload={"take_id": take.id, "params": params})
        session.add(job)
        await session.flush()
        take.job_id = job.id
        takes.append(take)

    if shot.status == "pending":
        shot.status = "generating"
    return takes


def build_request(params: dict[str, Any], storage: Storage) -> GenRequest:
    """把 Take.params 快照还原成适配器要的 GenRequest。"""
    slots: dict[str, list[ResolvedInput]] = {}
    for slot, items in (params.get("slots") or {}).items():
        for it in items:
            path = storage.local_path(it["storage_key"])
            if path is None:
                raise GenerationError("当前存储后端没有本地路径（S3 模式在路线第 6 步支持）")
            slots.setdefault(slot, []).append(ResolvedInput(
                asset_id=it.get("asset_id"), entity_id=it.get("entity_id"), role=it.get("role"),
                path=path, mime=it.get("mime") or "application/octet-stream", name=it.get("name") or "",
            ))
    return GenRequest(
        step_kind=params.get("step_kind", "video"),
        prompt=params.get("prompt", ""),
        negative=params.get("negative"),
        slots=slots,
        duration=params.get("duration"),
        aspect=params.get("aspect"),
        seed=params.get("seed"),
        extra=params.get("extra") or {},
    )
