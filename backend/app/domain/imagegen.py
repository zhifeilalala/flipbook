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
) -> list[Job]:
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
        })
        s.add(job)
        jobs.append(job)
    await s.flush()
    return jobs
