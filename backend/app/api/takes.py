from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.assets import asset_out
from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import AssetOut, GenerateRequest, SelectTake, ShotOut, TakeOut, TrimTake
from app.db.models import Asset, Job, Project, Scene, Shot, Take
from app.domain.generation import GenerationError, enqueue_generation
from app.state import AppState

router = APIRouter(tags=["takes"])


def take_out(t: Take, asset: Asset | None, state: AppState, selected_id: str | None,
             job: Job | None = None) -> TakeOut:
    out = TakeOut.model_validate(t)
    out.output = asset_out(asset, state) if asset else None
    out.selected = t.id == selected_id
    if job is not None:
        out.progress = job.progress
        # 已经成功的不再带旧的报错文字（重试成功后任务里可能还留着上一次失败的原因）
        out.error_message = None if t.status == "done" else (job.error or {}).get("message")
    return out


@router.post("/shots/{shot_id}/generate", response_model=list[TakeOut], status_code=202)
async def generate(shot_id: str, body: GenerateRequest, s: AsyncSession = Depends(get_session),
                   state: AppState = Depends(get_state)):
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    aspect = body.aspect
    if aspect is None:
        scene = await s.get(Scene, shot.scene_id)
        project = await s.get(Project, scene.project_id) if scene else None
        aspect = project.aspect if project else None
    try:
        takes = await enqueue_generation(
            s, state.registry, shot, provider_id=body.provider, count=body.count, step_kind=body.step_kind,
            prompt=body.prompt, negative=body.negative, duration=body.duration, aspect=aspect,
            seed=body.seed, slots=body.slots, extra=body.extra, mode=body.mode,
        )
    except GenerationError as e:
        raise bad_request(str(e), "generation_rejected") from e
    await s.commit()
    for t in takes:
        state.bus.publish("take.created", take_id=t.id, shot_id=shot.id, job_id=t.job_id)
    return [take_out(t, None, state, shot.selected_take_id) for t in takes]


@router.get("/shots/{shot_id}/takes", response_model=list[TakeOut])
async def list_takes(shot_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    rows = (await s.execute(
        select(Take, Asset, Job).outerjoin(Asset, Asset.id == Take.output_asset_id)
        .outerjoin(Job, Job.id == Take.job_id)
        .where(Take.shot_id == shot_id).order_by(Take.number)
    )).all()
    return [take_out(t, a, state, shot.selected_take_id, j) for t, a, j in rows]


@router.post("/shots/{shot_id}/select", response_model=ShotOut)
async def select_take(shot_id: str, body: SelectTake, s: AsyncSession = Depends(get_session),
                      state: AppState = Depends(get_state)):
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    if body.take_id:
        take = await s.get(Take, body.take_id)
        if take is None or take.shot_id != shot_id:
            raise bad_request("这条 Take 不属于这个镜头")
        if take.status != "done":
            raise bad_request("只能选定已完成的 Take")
        shot.status = "selected"
    else:
        shot.status = "review"
    shot.selected_take_id = body.take_id
    await s.commit()
    state.bus.publish("shot.updated", shot_id=shot.id, selected_take_id=shot.selected_take_id)
    return shot


@router.patch("/takes/{take_id}/trim", response_model=TakeOut)
async def trim_take(take_id: str, body: TrimTake, s: AsyncSession = Depends(get_session),
                    state: AppState = Depends(get_state)):
    """粗剪：设这条成片的入点 / 出点（秒）。不动文件，只记下来，预览和导出时用。"""
    t = await s.get(Take, take_id)
    if t is None:
        raise not_found("Take")
    asset = await s.get(Asset, t.output_asset_id) if t.output_asset_id else None
    if asset is None or asset.kind != "video":
        raise bad_request("这条 Take 还没有生成好的视频")
    dur = asset.duration
    a = max(0.0, body.trim_in) if body.trim_in is not None else None
    b = body.trim_out
    if dur and b is not None:
        b = min(b, dur)
    if b is not None and b <= (a or 0) + 0.1:
        raise bad_request("出点要比入点晚至少 0.1 秒")
    # 跟整段一样就存成空，表示没剪
    t.trim_in = a if a and a > 0.01 else None
    t.trim_out = b if b is not None and not (dur and b >= dur - 0.01) else None
    await s.commit()
    shot = await s.get(Shot, t.shot_id)
    state.bus.publish("shot.updated", shot_id=t.shot_id)
    return take_out(t, asset, state, shot.selected_take_id if shot else None)


@router.post("/takes/{take_id}/rerun", response_model=list[TakeOut], status_code=202)
async def rerun(take_id: str, provider: str | None = None, s: AsyncSession = Depends(get_session),
                state: AppState = Depends(get_state)):
    """同样的参数（含 seed 和槽位）再跑一次；传 provider 就换模型重跑。"""
    t = await s.get(Take, take_id)
    if t is None:
        raise not_found("Take")
    if t.provider == "upload" and not provider:
        raise bad_request("这条是上传的文件，没法重跑；换个模型重新生成，或者再上传一个", "upload_take")
    shot = await s.get(Shot, t.shot_id)
    p = t.params
    slots = {k: [i["asset_id"] for i in v if i.get("asset_id")] for k, v in (p.get("slots") or {}).items()}
    try:
        takes = await enqueue_generation(
            s, state.registry, shot, provider_id=provider or t.provider, count=1, step_kind=t.step_kind,
            prompt=p.get("prompt_raw") or p.get("prompt"), negative=p.get("negative"), duration=p.get("duration"),
            aspect=p.get("aspect"), seed=p.get("seed"), slots=slots, extra=p.get("extra") or {}, mode=p.get("mode"),
        )
    except GenerationError as e:
        raise bad_request(str(e), "generation_rejected") from e
    await s.commit()
    return [take_out(x, None, state, shot.selected_take_id) for x in takes]


# ---------------- 截帧 ----------------

class FrameRequest(BaseModel):
    time: float | None = None     # 秒；不传就是第一帧
    last: bool = False            # 取最后一帧（接下一段最常用）
    entity_id: str | None = None  # 顺便放进这个设定（角色 / 场景 / 道具…）；不传就是「未归类」


async def _take_video(s: AsyncSession, take_id: str) -> tuple[Take, Asset]:
    t = await s.get(Take, take_id)
    if t is None:
        raise not_found("Take")
    video = await s.get(Asset, t.output_asset_id) if t.output_asset_id else None
    if video is None or video.kind != "video":
        raise bad_request("这条 Take 还没有生成好的视频")
    return t, video


async def _extract(state: AppState, video: Asset, body: FrameRequest, out):
    from app.media.frames import FrameError, extract_frame

    try:
        await extract_frame(state.storage.local_path(video.storage_key), out, time=body.time, last=body.last)
    except FrameError as e:
        raise bad_request(str(e), "frame_failed") from e


@router.get("/takes/{take_id}/frame", include_in_schema=False)
async def preview_frame(take_id: str, time: float | None = None, last: bool = False,
                        s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """只看不存：弹窗里先给用户看截到的画面，选了用途再存。"""
    import tempfile
    from pathlib import Path

    from fastapi.responses import Response

    _, video = await _take_video(s, take_id)
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "frame.png"
        await _extract(state, video, FrameRequest(time=time, last=last), out)
        data = out.read_bytes()
    return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/takes/{take_id}/frame", response_model=AssetOut, status_code=201)
async def capture_frame(take_id: str, body: FrameRequest, s: AsyncSession = Depends(get_session),
                        state: AppState = Depends(get_state)):
    """把成片里的一帧截成图片，存进本项目素材库，记下它来自哪段视频。"""
    import tempfile
    import uuid
    from pathlib import Path

    from app.db.models import Lineage
    from app.domain.assets import ingest_file

    t, video = await _take_video(s, take_id)
    shot = await s.get(Shot, t.shot_id)
    scene = await s.get(Scene, shot.scene_id) if shot else None

    from app.domain.naming import take_label, unique_name

    tag = "尾帧" if body.last else f"{max(0.0, body.time or 0.0):.2f}s"
    project_id = video.project_id or (scene.project_id if scene else None)
    name = await unique_name(s, project_id, f"{await take_label(s, t)}_{tag}.png")
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / f"{uuid.uuid4().hex}.png"
        await _extract(state, video, body, out)
        asset = await ingest_file(s, state.storage, out, project_id=project_id,
                                  source="frame", name=name, move=True)
    has = (await s.execute(select(Lineage.id).where(Lineage.child_asset_id == asset.id,
                                                    Lineage.parent_asset_id == video.id))).first()
    if not has:
        s.add(Lineage(child_asset_id=asset.id, parent_asset_id=video.id, role="frame"))
    if body.entity_id:
        from sqlalchemy import func

        from app.db.models import Entity, EntityAsset

        e = await s.get(Entity, body.entity_id)
        if e is None:
            raise bad_request("找不到这个设定")
        if await s.get(EntityAsset, (e.id, asset.id)) is None:
            n = (await s.execute(select(func.count()).select_from(EntityAsset).where(EntityAsset.entity_id == e.id))).scalar()
            s.add(EntityAsset(entity_id=e.id, asset_id=asset.id, role="main" if n == 0 else "other", order=n))
            e.version += 1
    await s.commit()
    state.bus.publish("asset.ready", asset_id=asset.id)
    return asset_out(asset, state)


# ---------------- 删除 ----------------

async def _delete_take(s: AsyncSession, state: AppState, take: Take) -> None:
    """删一条 Take：还在跑就先取消；成片没被别处用到就一起从素材库移走（软删除）。"""
    from datetime import datetime, timezone

    from app.db.models import EntityAsset, Lineage, ShotInput

    job = await s.get(Job, take.job_id) if take.job_id else None
    if job is not None:
        if job.status in ("queued", "running"):
            if job.external_id and job.provider:
                try:
                    await state.registry.get(job.provider).cancel(job.external_id)
                except Exception:  # noqa: BLE001 —— 远端取消失败也照删
                    pass
            job.status = "canceled"      # 不删任务行，后台可能正拿着它
        else:
            await s.delete(job)

    shot = await s.get(Shot, take.shot_id)
    if shot is not None and shot.selected_take_id == take.id:
        shot.selected_take_id = None
        shot.status = "review"

    for row in (await s.execute(select(Lineage).where(Lineage.take_id == take.id))).scalars().all():
        await s.delete(row)

    if take.output_asset_id:
        aid = take.output_asset_id
        used = (await s.execute(select(Lineage.id).where(Lineage.parent_asset_id == aid).limit(1))).first() \
            or (await s.execute(select(ShotInput.id).where(ShotInput.asset_id == aid).limit(1))).first() \
            or (await s.execute(select(EntityAsset.asset_id).where(EntityAsset.asset_id == aid).limit(1))).first()
        asset = await s.get(Asset, aid)
        if asset is not None and not used:
            asset.deleted_at = datetime.now(timezone.utc)
    await s.delete(take)


@router.delete("/takes/{take_id}", status_code=204)
async def delete_take(take_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    take = await s.get(Take, take_id)
    if take is None:
        raise not_found("Take")
    shot_id = take.shot_id
    await _delete_take(s, state, take)
    await s.commit()
    state.bus.publish("shot.updated", shot_id=shot_id)


@router.post("/shots/{shot_id}/takes/cleanup")
async def cleanup_takes(shot_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """一键清掉这个镜头里失败和已取消的 Take。"""
    rows = (await s.execute(select(Take).where(Take.shot_id == shot_id, Take.status.in_(("failed", "canceled"))))).scalars().all()
    for t in rows:
        await _delete_take(s, state, t)
    await s.commit()
    state.bus.publish("shot.updated", shot_id=shot_id)
    return {"deleted": len(rows)}


@router.post("/shots/{shot_id}/takes/upload", response_model=TakeOut, status_code=201)
async def upload_take(shot_id: str, file: UploadFile | None = File(None), asset_id: str | None = Form(None),
                      select_it: bool = Form(True), s: AsyncSession = Depends(get_session),
                      state: AppState = Depends(get_state)):
    """把外面做好的视频或图片（界面动画、字幕卡、人物卡……）当成这个镜头的一条 Take，默认直接选用。
    传 file 是从电脑上传；传 asset_id 是用素材库里已有的文件。"""
    import shutil
    import uuid

    from sqlalchemy import func

    from app.domain.assets import ingest_file

    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    scene = await s.get(Scene, shot.scene_id)
    if file is not None:
        tmp_dir = state.settings.resolve("./data/tmp")
        tmp_dir.mkdir(parents=True, exist_ok=True)
        name = file.filename or "upload"
        tmp = tmp_dir / f"{uuid.uuid4().hex}_{name}"
        with open(tmp, "wb") as f:
            shutil.copyfileobj(file.file, f)
        asset = await ingest_file(s, state.storage, tmp, project_id=scene.project_id if scene else None,
                                  source="upload", name=name, move=True)
    elif asset_id:
        asset = await s.get(Asset, asset_id)
        if asset is None or asset.deleted_at is not None:
            raise not_found("素材")
    else:
        raise bad_request("要传一个文件，或素材库里的 asset_id")
    if asset.kind not in ("video", "image"):
        raise bad_request("只能用视频或图片当成片")
    last = (await s.execute(select(func.max(Take.number)).where(Take.shot_id == shot.id))).scalar() or 0
    take = Take(shot_id=shot.id, number=last + 1, step_kind="video" if asset.kind == "video" else "keyframe",
                provider="upload", params={"source": "upload", "name": asset.name}, status="done",
                output_asset_id=asset.id)
    s.add(take)
    await s.flush()
    if select_it:
        shot.selected_take_id = take.id
        shot.status = "selected"
    elif shot.status == "pending":
        shot.status = "review"
    await s.commit()
    state.bus.publish("asset.ready", asset_id=asset.id)
    state.bus.publish("shot.updated", shot_id=shot.id, selected_take_id=shot.selected_take_id)
    return take_out(take, asset, state, shot.selected_take_id)
