"""生图：不挂在镜头 Take 上的图片生成。

视频是「镜头 → Take → 选用」；图片的用途更散（设定图、首尾帧、参考图、随手出一张），
所以单独一条路：一次生成 = 几个 kind="image" 的 job，结果全进素材库，
由界面在弹窗里挑一张「用在哪」（放进镜头首帧 / 加进设定…）。

job.payload：
  params      和 Take.params 同样的快照（worker 用 build_request 还原）
  project_id  结果放进哪个项目的素材库（None = 全局）
  target      {"type": "shot", "shot_id", "slot": "first"|"last"|"ref"} | {"type": "entity", "entity_id"} | None
  target_key  "shot:<id>:first" / "entity:<id>" / "library"，弹窗按它找历史
  label       结果文件名前缀，比如「0-1-S01_首帧」「博士_设定图」
"""
from __future__ import annotations

import random
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Entity, Job, Scene, Shot
from app.domain.generation import GenerationError, check_capabilities, snapshot_slots
from app.domain.mentions import normalize_slots, resolve_mentions
from app.domain.naming import clean
from app.providers.registry import ProviderRegistry

IMAGE_STEP = "keyframe"     # 能力里「出图」的步骤名（和 aigate 工作流的「图片」一致）
SLOT_NAMES = {"first": "首帧", "last": "尾帧", "ref": "参考"}


def target_key(target: dict[str, Any] | None) -> str:
    if not target:
        return "library"
    if target.get("type") == "shot":
        return f"shot:{target['shot_id']}:{target.get('slot') or 'ref'}"
    if target.get("type") == "entity":
        return f"entity:{target['entity_id']}"
    return "library"


async def _label(s: AsyncSession, target: dict[str, Any] | None) -> str:
    if target and target.get("type") == "shot":
        shot = await s.get(Shot, target["shot_id"])
        if shot is None:
            raise GenerationError("找不到这个镜头")
        scene = await s.get(Scene, shot.scene_id)
        code = "-".join(x for x in (clean(scene.code) if scene else "", clean(shot.code)) if x)
        return f"{code or '镜头'}_{SLOT_NAMES.get(target.get('slot') or 'ref', '参考')}"
    if target and target.get("type") == "entity":
        e = await s.get(Entity, target["entity_id"])
        if e is None:
            raise GenerationError("找不到这个设定")
        return f"{clean(e.name) or '设定'}_设定图"
    return "生图"


async def enqueue_images(
    s: AsyncSession,
    registry: ProviderRegistry,
    *,
    provider_id: str,
    prompt: str,
    project_id: str | None,
    refs: list[str] | None = None,
    target: dict[str, Any] | None = None,
    count: int = 1,
    negative: str | None = None,
    aspect: str | None = None,
    seed: int | None = None,
    extra: dict[str, Any] | None = None,
    auto_attach: bool = False,
) -> list[Job]:
    """auto_attach：完成后直接把图放进 target 设定（一键补图用），不等人挑。"""
    try:
        provider = registry.get(provider_id)
    except KeyError as e:
        raise GenerationError(str(e)) from e
    caps = provider.capabilities()
    if IMAGE_STEP not in caps.step_kinds:
        raise GenerationError(f"「{provider.name}」不是出图模型")
    if not 1 <= count <= 8:
        raise GenerationError("一次出 1 到 8 张")
    if not prompt.strip():
        raise GenerationError("先写提示词")

    snap = normalize_slots(await snapshot_slots(s, "", IMAGE_STEP, {"reference": refs or []}), caps)
    check_capabilities(caps, IMAGE_STEP, snap, None, aspect)
    for need in caps.requires:
        if not snap.get(need):
            raise GenerationError("这个模型至少要 1 张参考图")

    label = await _label(s, target)
    key = target_key(target)
    # 每张图一个序号（博士_设定图_1、_2…）：几个任务同时完成时各自入库，靠这个不撞名
    from sqlalchemy import select

    prev = (await s.execute(select(Job.payload).where(Job.kind == "image").order_by(Job.created_at.desc()).limit(2000))).scalars().all()
    start = max((p.get("seq") or 0 for p in prev if p.get("label") == label and p.get("project_id") == project_id), default=0)
    jobs = []
    for i in range(count):
        job_seed = (seed + i) if seed is not None else random.randint(0, 2**31 - 1)
        params = {"step_kind": IMAGE_STEP, "prompt": resolve_mentions(prompt, snap), "prompt_raw": prompt,
                  "negative": negative, "duration": None, "aspect": aspect, "seed": job_seed,
                  "slots": snap, "extra": extra or {}}
        job = Job(kind="image", provider=provider_id, payload={
            "params": params, "project_id": project_id, "target": target, "target_key": key, "label": label, "seq": start + i + 1,
            "auto_attach": auto_attach,
        })
        s.add(job)
        jobs.append(job)
    await s.flush()
    return jobs


# 一键补图时各类设定默认的画幅：角色版是横排三视图，道具单独一件
KIND_ASPECT = {"character": "16:9", "location": "16:9", "style": "16:9", "prop": "1:1"}


async def fill_entities(
    s: AsyncSession, registry: ProviderRegistry, *, provider_id: str, project_id: str | None, entity_ids: list[str],
) -> tuple[list[Job], list[dict[str, str]]]:
    """给还没有图的设定各生成 1 张，用它自己的设定图提示词（没有就用说明），完成后自动放进设定。
    已经有图、没写提示词、或已经在生成的跳过。返回（任务, 跳过的原因）。"""
    from sqlalchemy import func, select

    from app.db.models import Asset, EntityAsset

    active = {j.payload.get("target_key") for j in (await s.execute(
        select(Job).where(Job.kind == "image", Job.status.in_(("queued", "running"))))).scalars().all()}
    jobs, skipped = [], []
    for eid in dict.fromkeys(entity_ids):
        e = await s.get(Entity, eid)
        if e is None:
            continue
        n = (await s.execute(select(func.count()).select_from(EntityAsset).join(Asset, Asset.id == EntityAsset.asset_id)
                             .where(EntityAsset.entity_id == eid, Asset.deleted_at.is_(None), Asset.kind == "image"))).scalar()
        prompt = (e.image_prompt or "").strip()      # 只认设定图提示词；只有一句说明的不算完整，不生成
        reason = "已经有图" if n else "没写设定图提示词" if not prompt else             "正在生成" if f"entity:{eid}" in active else ""
        if reason:
            skipped.append({"entity_id": eid, "name": e.name, "reason": reason})
            continue
        jobs += await enqueue_images(s, registry, provider_id=provider_id, prompt=prompt, project_id=project_id,
                                     target={"type": "entity", "entity_id": eid}, count=1,
                                     aspect=KIND_ASPECT.get(e.kind, "16:9"), auto_attach=True)
    return jobs, skipped


async def fill_shots(
    s: AsyncSession, registry: ProviderRegistry, *, provider_id: str, shot_ids: list[str],
) -> tuple[list[Job], list[dict[str, str]]]:
    """没有任何参考的镜头（空镜、字幕卡、抽象画面）各按画面提示词生成 1 张，完成后自动放进镜头的参考图。
    已经有参考、没写画面提示词、或已经在生成的跳过。"""
    from sqlalchemy import func, select

    from app.db.models import Project, ShotInput

    active = {j.payload.get("target_key") for j in (await s.execute(
        select(Job).where(Job.kind == "image", Job.status.in_(("queued", "running"))))).scalars().all()}
    jobs, skipped = [], []
    for sid in dict.fromkeys(shot_ids):
        shot = await s.get(Shot, sid)
        if shot is None:
            continue
        scene = await s.get(Scene, shot.scene_id)
        project = await s.get(Project, scene.project_id) if scene else None
        n = (await s.execute(select(func.count()).select_from(ShotInput).where(ShotInput.shot_id == sid))).scalar()
        prompt = (shot.image_prompt or "").strip()
        target = {"type": "shot", "shot_id": sid, "slot": "ref"}
        if n:
            reason = "已经有参考"
        elif not prompt:
            reason = "没写画面提示词"
        elif target_key(target) in active:
            reason = "正在生成"
        else:
            reason = ""
        if reason:
            skipped.append({"shot_id": sid, "name": shot.code, "reason": reason})
            continue
        jobs += await enqueue_images(s, registry, provider_id=provider_id, prompt=prompt,
                                     project_id=project.id if project else None, target=target, count=1,
                                     aspect=project.aspect if project else "16:9", auto_attach=True)
    return jobs, skipped
