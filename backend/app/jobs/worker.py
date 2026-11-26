"""任务 worker：提交 → 轮询 → 下载 → 入库。

状态都在数据库里，所以后端重启后会接着轮询还没完成的任务，不会重复提交。
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.models import Job, Lineage, Shot, Take
from app.domain.assets import ingest_file
from app.domain.generation import GenerationError, build_request
from app.domain.naming import take_label, unique_name
from app.jobs.download import download
from app.jobs.events import EventBus
from app.providers.base import ProviderError, State
from app.providers.registry import ProviderRegistry
from app.storage import Storage

log = logging.getLogger(__name__)
ACTIVE = ("queued", "running")
KINDS = ("generate", "image")   # image：生图任务，不挂 Take（见 domain/imagegen.py）


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Worker:
    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession], storage: Storage,
                 registry: ProviderRegistry, bus: EventBus, settings: Settings):
        self.sessionmaker = sessionmaker
        self.storage = storage
        self.registry = registry
        self.bus = bus
        self.poll = settings.worker.poll_interval
        self.max_attempts = settings.worker.max_attempts
        self.tmp_dir = settings.resolve("./data/tmp")
        self._inflight: set[str] = set()
        self._tasks: set[asyncio.Task] = set()

    # ---------- 主循环 ----------

    async def run(self, stop: asyncio.Event) -> None:
        log.info("worker 启动")
        while not stop.is_set():
            try:
                await self.tick()
            except Exception:  # noqa: BLE001
                log.exception("worker tick 出错")
            try:
                await asyncio.wait_for(stop.wait(), timeout=min(1.0, self.poll))
            except asyncio.TimeoutError:
                pass
        for t in list(self._tasks):
            t.cancel()

    async def tick(self) -> None:
        now = utcnow()
        async with self.sessionmaker() as s:
            jobs = (await s.execute(
                select(Job).where(Job.kind.in_(KINDS), Job.status.in_(ACTIVE),
                                  or_(Job.next_check_at.is_(None), Job.next_check_at <= now))
                .order_by(Job.created_at)
            )).scalars().all()
            running = dict((await s.execute(
                select(Job.provider, func.count()).where(Job.kind.in_(KINDS), Job.status == "running",
                                                         Job.external_id.is_not(None))
                .group_by(Job.provider)
            )).all())

        for job in jobs:
            if job.id in self._inflight:
                continue
            if job.external_id is None:
                # 还没提交：受模型的并发上限约束
                try:
                    limit = self.registry.get(job.provider).capabilities().max_parallel
                except KeyError:
                    limit = 1
                if running.get(job.provider, 0) >= limit:
                    continue
                running[job.provider] = running.get(job.provider, 0) + 1
            self._spawn(job.id)

    async def run_until_idle(self, timeout: float = 600) -> None:
        """命令行用：一直跑到没有活动任务为止。"""
        deadline = asyncio.get_running_loop().time() + timeout
        while True:
            await self.tick()
            if self._tasks:
                await asyncio.wait(self._tasks, timeout=1)
            async with self.sessionmaker() as s:
                n = (await s.execute(select(func.count()).select_from(Job)
                                     .where(Job.kind.in_(KINDS), Job.status.in_(ACTIVE)))).scalar()
            if not n and not self._tasks:
                return
            if asyncio.get_running_loop().time() > deadline:
                raise TimeoutError("等待生成超时")
            await asyncio.sleep(min(1.0, self.poll))

    def _spawn(self, job_id: str) -> None:
        self._inflight.add(job_id)
        task = asyncio.create_task(self._step(job_id))
        self._tasks.add(task)

        def _done(t: asyncio.Task) -> None:
            self._tasks.discard(t)
            self._inflight.discard(job_id)

        task.add_done_callback(_done)

    # ---------- 单个任务的一步 ----------

    async def _step(self, job_id: str) -> None:
        async with self.sessionmaker() as s:
            job = await s.get(Job, job_id)
            if job is None or job.status not in ACTIVE:
                return
            take = (await s.get(Take, job.payload["take_id"]) if job.payload.get("take_id") else None)
            try:
                provider = self.registry.get(job.provider)
                if job.external_id is None:
                    await self._submit(s, job, take, provider)
                else:
                    await self._poll(s, job, take, provider)
            except KeyError as e:
                self._fail(job, take, str(e), retryable=False)
            except (ProviderError, GenerationError) as e:
                self._fail(job, take, str(e), retryable=getattr(e, "retryable", False),
                           detail=getattr(e, "detail", None))
            except Exception as e:  # noqa: BLE001 —— 网络超时之类，按可重试处理
                log.exception("任务 %s 出错", job_id)
                self._fail(job, take, f"{type(e).__name__}: {e}", retryable=True)
            await s.commit()
            self._publish(job, take)

    async def _submit(self, s: AsyncSession, job: Job, take: Take | None, provider) -> None:
        req = build_request(job.payload["params"], self.storage)
        job.external_id = await provider.submit(req)
        job.status = "running"
        job.progress = 0.0
        job.next_check_at = utcnow() + timedelta(seconds=self.poll)
        if take:
            take.status = "running"

    async def _poll(self, s: AsyncSession, job: Job, take: Take | None, provider) -> None:
        st = await provider.status(job.external_id)
        if st.state in (State.queued, State.running):
            job.progress = st.progress if st.progress is not None else job.progress
            job.next_check_at = utcnow() + timedelta(seconds=self.poll)
            # 进行中的提示（排队位置等）每次都覆盖，没有就清掉
            job.error = {"message": st.message, "transient": True} if st.message else None
            return
        if st.state == State.canceled:
            job.status = "canceled"
            if take:
                take.status = "canceled"
            return
        if st.state == State.failed:
            self._fail(job, take, st.message or "模型返回失败", retryable=False)
            return

        # 成功：立刻下载（aigate 的链接随实例释放失效）
        files = await provider.fetch(job.external_id)
        if not files:
            raise ProviderError("模型没有返回文件", retryable=False)
        if take is None:
            await self._finish_image(s, job, files)
            return
        project_id = await self._project_of(s, take)
        assets = []
        for f in files:
            local: Path = await download(f, self.tmp_dir)
            name = await unique_name(s, project_id, f"{await take_label(s, take)}{Path(f.filename).suffix}")
            assets.append(await ingest_file(s, self.storage, local, project_id=project_id,
                                            source="generated", name=name, move=True, reuse=False))
        output = _pick_output(assets, take.step_kind if take else "video")
        job.status = "done"
        job.progress = 1.0
        job.error = None
        if take:
            take.status = "done"
            take.output_asset_id = output.id
            for slot, items in (take.params.get("slots") or {}).items():
                for it in items:
                    s.add(Lineage(child_asset_id=output.id, parent_asset_id=it.get("asset_id"),
                                  parent_entity_id=it.get("entity_id"), role=slot, take_id=take.id))
            shot = await s.get(Shot, take.shot_id)
            if shot and shot.status in ("pending", "generating"):
                shot.status = "review"
        job.payload = {**job.payload, "output_asset_ids": [a.id for a in assets]}

    async def _finish_image(self, s: AsyncSession, job: Job, files) -> None:
        """生图任务完成：图片全部进素材库（名字带用途），记下参考图来历。放到哪由界面决定。"""
        project_id = job.payload.get("project_id")
        label = job.payload.get("label") or "生图"
        assets = []
        seq = job.payload.get("seq") or 1
        for i, f in enumerate(files):
            local: Path = await download(f, self.tmp_dir)
            stem = f"{label}_{seq}" + (f"-{i + 1}" if len(files) > 1 else "")
            name = await unique_name(s, project_id, f"{stem}{Path(f.filename).suffix or '.png'}")
            a = await ingest_file(s, self.storage, local, project_id=project_id, source="generated",
                                  name=name, move=True, reuse=False)
            a.tags = ["生图"]
            assets.append(a)
        for a in assets:
            for slot, items in (job.payload.get("params", {}).get("slots") or {}).items():
                for it in items:
                    s.add(Lineage(child_asset_id=a.id, parent_asset_id=it.get("asset_id"),
                                  parent_entity_id=it.get("entity_id"), role=slot))
        target = job.payload.get("target") or {}
        if job.payload.get("auto_attach") and assets:
            if target.get("type") == "entity":
                await self._attach(s, target["entity_id"], assets[0])
            elif target.get("type") == "shot":
                await self._attach_shot(s, target["shot_id"], target.get("slot") or "ref", assets[0])
        job.status, job.progress, job.error = "done", 1.0, None
        job.payload = {**job.payload, "output_asset_ids": [a.id for a in assets]}

    async def _attach(self, s: AsyncSession, entity_id: str, asset) -> None:
        """一键补图：放进设定，设定原来没图就当封面。"""
        from app.db.models import Entity, EntityAsset

        e = await s.get(Entity, entity_id)
        if e is None:
            return
        n = (await s.execute(select(func.count()).select_from(EntityAsset).where(EntityAsset.entity_id == e.id))).scalar()
        s.add(EntityAsset(entity_id=e.id, asset_id=asset.id, role="main" if n == 0 else "other", order=n))
        e.version += 1

    async def _attach_shot(self, s: AsyncSession, shot_id: str, slot: str, asset) -> None:
        """一键补参考：放进镜头的参考图（首帧 / 尾帧则替换原来的）。"""
        from app.db.models import ShotInput

        name = {"first": "first_frame", "last": "last_frame"}.get(slot, "reference")
        rows = (await s.execute(select(ShotInput).where(ShotInput.shot_id == shot_id, ShotInput.step_kind == "video",
                                                        ShotInput.slot == name))).scalars().all()
        if name != "reference":
            for r in rows:
                await s.delete(r)
            rows = []
        s.add(ShotInput(shot_id=shot_id, step_kind="video", slot=name, asset_id=asset.id, order=len(rows)))

    def _fail(self, job: Job, take: Take | None, message: str, *, retryable: bool, detail: Any = None) -> None:
        job.attempts += 1
        job.error = {"message": message, "detail": _jsonable(detail)}
        if retryable and job.attempts < self.max_attempts:
            # 指数退避：3s、6s、12s……
            job.next_check_at = utcnow() + timedelta(seconds=self.poll * (2 ** (job.attempts - 1)))
            return
        job.status = "failed"
        if take:
            take.status = "failed"

    async def _project_of(self, s: AsyncSession, take: Take | None) -> str | None:
        if take is None:
            return None
        from app.db.models import Scene

        shot = await s.get(Shot, take.shot_id)
        scene = await s.get(Scene, shot.scene_id) if shot else None
        return scene.project_id if scene else None

    def _publish(self, job: Job, take: Take | None) -> None:
        etype = {"done": "job.done", "failed": "job.failed", "canceled": "job.canceled"}.get(job.status, "job.progress")
        self.bus.publish(etype, job_id=job.id, kind=job.kind, status=job.status, progress=job.progress,
                         take_id=take.id if take else None, shot_id=take.shot_id if take else None,
                         target_key=job.payload.get("target_key"), error=job.error)


def _pick_output(assets, step_kind: str):
    """一个任务可能出好几个文件（比如基础版 + 超分版），取同类型里最大的那个当正片。"""
    want = "image" if step_kind == "keyframe" else "audio" if step_kind in ("voice", "sfx") else "video"
    same = [a for a in assets if a.kind == want]
    return max(same, key=lambda a: a.size or 0) if same else assets[0]


def _jsonable(x: Any) -> Any:
    if x is None or isinstance(x, (str, int, float, bool)):
        return x
    if isinstance(x, dict):
        return {str(k): _jsonable(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_jsonable(v) for v in x]
    return str(x)
