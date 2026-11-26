from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Body, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import (
    ImportResult, ProjectCreate, ProjectOut, ProjectUpdate, SceneCreate, SceneOut, SceneUpdate, ShotCreate,
    ShotOut, ShotUpdate,
)
from app.db.models import Asset, Entity, Project, Scene, Shot, Take
from app.importers.shotlist import ShotlistError, apply_shotlist, json_schema, parse_shotlist
from app.state import AppState

router = APIRouter(tags=["projects"])


@router.get("/projects", response_model=list[ProjectOut])
async def list_projects(s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    projects = (await s.execute(
        select(Project).where(Project.deleted_at.is_(None)).order_by(Project.updated_at.desc())
    )).scalars().all()
    stats = {row[0]: row[1:] for row in (await s.execute(
        select(Scene.project_id, func.count(Shot.id), func.count(Shot.selected_take_id),
               func.coalesce(func.sum(Shot.duration), 0))
        .join(Shot, Shot.scene_id == Scene.id).group_by(Scene.project_id)
    )).all()}
    out = []
    for p in projects:
        item = ProjectOut.model_validate(p)
        n, sel, dur = stats.get(p.id, (0, 0, 0))
        item.shot_count, item.selected_count, item.total_duration = n, sel, float(dur or 0)
        item.cover_url = await _cover(s, state, p.id)
        out.append(item)
    return out


async def _cover(s: AsyncSession, state: AppState, project_id: str) -> str | None:
    """封面：最近一条选定的 Take，没有就用最近完成的 Take。"""
    base = (select(Asset.storage_key).join(Take, Take.output_asset_id == Asset.id)
            .join(Shot, Shot.id == Take.shot_id).join(Scene, Scene.id == Shot.scene_id)
            .where(Scene.project_id == project_id, Take.status == "done"))
    key = (await s.execute(base.where(Shot.selected_take_id == Take.id)
                           .order_by(Take.updated_at.desc()).limit(1))).scalar()
    if key is None:
        key = (await s.execute(base.order_by(Take.updated_at.desc()).limit(1))).scalar()
    return state.storage.url(key) if key else None


@router.post("/projects/import", response_model=ImportResult, status_code=201)
async def import_shotlist(body: dict | str = Body(...), s: AsyncSession = Depends(get_session),
                          state: AppState = Depends(get_state)):
    """导入分镜 JSON，新建一个项目。body 可以是 JSON 对象，也可以是包着 ```json 的文本。"""
    return await _import(body, None, s, state)


@router.post("/projects/{project_id}/import", response_model=ImportResult)
async def merge_shotlist(project_id: str, body: dict | str = Body(...), s: AsyncSession = Depends(get_session),
                         state: AppState = Depends(get_state)):
    """把分镜合并进已有项目：按场号和镜头号对应，只更新文字，不动 Take 和选定。"""
    return await _import(body, project_id, s, state)


async def _import(body, project_id, s, state):
    import json

    raw = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False, indent=2)
    try:
        doc = parse_shotlist(body)
        result = await apply_shotlist(s, state.storage, doc, project_id=project_id, raw=raw)
    except ShotlistError as e:
        from fastapi import HTTPException

        raise HTTPException(400, {"code": "invalid_shotlist", "message": str(e), "detail": e.problems}) from e
    await s.commit()
    return result


@router.get("/schemas/shotlist", include_in_schema=False)
async def shotlist_schema():
    return json_schema()


@router.post("/projects", response_model=ProjectOut, status_code=201)
async def create_project(body: ProjectCreate, s: AsyncSession = Depends(get_session)):
    p = Project(name=body.name, aspect=body.aspect, style_lock=body.style_lock)
    s.add(p)
    await s.commit()
    return p


@router.get("/projects/{project_id}", response_model=ProjectOut)
async def get_project(project_id: str, s: AsyncSession = Depends(get_session)):
    p = await s.get(Project, project_id)
    if p is None or p.deleted_at:
        raise not_found("项目")
    return p


@router.patch("/projects/{project_id}", response_model=ProjectOut)
async def update_project(project_id: str, body: ProjectUpdate, s: AsyncSession = Depends(get_session)):
    p = await s.get(Project, project_id)
    if p is None or p.deleted_at:
        raise not_found("项目")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    await s.commit()
    return p


@router.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """移到「最近删除」：项目、镜头、视频都还在，可以恢复。还在排队 / 生成的任务会取消。"""
    from app.db.models import Job

    p = await s.get(Project, project_id)
    if p is None:
        raise not_found("项目")
    take_ids = select(Take.id).join(Shot, Shot.id == Take.shot_id).join(Scene, Scene.id == Shot.scene_id) \
        .where(Scene.project_id == project_id)
    ids = set((await s.execute(take_ids)).scalars().all())
    for job in (await s.execute(select(Job).where(Job.status.in_(("queued", "running"))))).scalars().all():
        if job.payload.get("take_id") in ids:
            if job.external_id and job.provider:
                try:
                    await state.registry.get(job.provider).cancel(job.external_id)
                except Exception:  # noqa: BLE001
                    pass
            job.status = "canceled"
            take = await s.get(Take, job.payload.get("take_id"))
            if take:
                take.status = "canceled"
    p.deleted_at = datetime.now(timezone.utc)
    await s.commit()
    state.bus.publish("shot.updated")


@router.get("/projects/trash/list", response_model=list[ProjectOut])
async def list_trash(s: AsyncSession = Depends(get_session)):
    return (await s.execute(select(Project).where(Project.deleted_at.is_not(None))
                            .order_by(Project.deleted_at.desc()))).scalars().all()


@router.delete("/projects/{project_id}/purge")
async def purge_project(project_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """彻底删除（只能删「最近删除」里的项目）：镜头、Take、设定、素材记录全部删掉，
    视频和图片文件如果别的项目没在用，也从硬盘上删掉。不能恢复。"""
    from sqlalchemy import delete, false, or_

    from app.db.models import AssetDerivative, Entity, EntityAsset, Job, Lineage, ShotInput, ShotStep
    from app.storage.base import derived_key

    p = await s.get(Project, project_id)
    if p is None:
        raise not_found("项目")
    if p.deleted_at is None:
        raise bad_request("先删除项目（移到最近删除），再彻底删除")

    scene_ids = list((await s.execute(select(Scene.id).where(Scene.project_id == project_id))).scalars())
    shot_ids = list((await s.execute(select(Shot.id).where(Shot.scene_id.in_(scene_ids)))).scalars()) if scene_ids else []
    takes = list((await s.execute(select(Take).where(Take.shot_id.in_(shot_ids)))).scalars()) if shot_ids else []
    take_ids = [t.id for t in takes]
    job_ids = [t.job_id for t in takes if t.job_id]
    entity_ids = list((await s.execute(select(Entity.id).where(Entity.project_id == project_id))).scalars())
    assets = list((await s.execute(select(Asset).where(Asset.project_id == project_id))).scalars())
    asset_ids = [a.id for a in assets]

    def _in(col, ids):
        return col.in_(ids) if ids else false()

    await s.execute(delete(Job).where(_in(Job.id, job_ids)))
    await s.execute(delete(Lineage).where(or_(_in(Lineage.take_id, take_ids), _in(Lineage.child_asset_id, asset_ids),
                                              _in(Lineage.parent_asset_id, asset_ids), _in(Lineage.parent_entity_id, entity_ids))))
    await s.execute(delete(ShotInput).where(or_(_in(ShotInput.shot_id, shot_ids), _in(ShotInput.asset_id, asset_ids),
                                                _in(ShotInput.entity_id, entity_ids))))
    await s.execute(delete(ShotStep).where(_in(ShotStep.shot_id, shot_ids)))
    await s.execute(delete(Take).where(_in(Take.id, take_ids)))
    # 别的项目的 Take 如果拿这个项目的素材当成片（几乎不会），断开引用
    for t in (await s.execute(select(Take).where(_in(Take.output_asset_id, asset_ids)))).scalars():
        t.output_asset_id = None
    await s.execute(delete(Shot).where(_in(Shot.id, shot_ids)))
    await s.execute(delete(Scene).where(_in(Scene.id, scene_ids)))
    await s.execute(delete(EntityAsset).where(or_(_in(EntityAsset.entity_id, entity_ids), _in(EntityAsset.asset_id, asset_ids))))
    await s.execute(delete(Entity).where(_in(Entity.id, entity_ids)))

    # 文件：同一份内容（同 hash）别的项目还有记录就留着
    files: list[str] = []
    for a in assets:
        shared = (await s.execute(select(func.count()).select_from(Asset)
                                  .where(Asset.hash == a.hash, Asset.project_id.is_distinct_from(project_id)))).scalar()
        derivs = list((await s.execute(select(AssetDerivative.storage_key).where(AssetDerivative.asset_id == a.id))).scalars())
        if not shared:
            files += [a.storage_key, derived_key(a.hash, "thumb.jpg"), *derivs]
    await s.execute(delete(AssetDerivative).where(_in(AssetDerivative.asset_id, asset_ids)))
    await s.execute(delete(Asset).where(_in(Asset.id, asset_ids)))
    await s.delete(p)
    await s.commit()

    removed = 0
    for key in dict.fromkeys(files):
        try:
            if await state.storage.exists(key):
                await state.storage.delete(key)
                removed += 1
        except Exception:  # noqa: BLE001 —— 文件删不掉不影响数据库
            pass
    return {"shots": len(shot_ids), "takes": len(take_ids), "entities": len(entity_ids), "assets": len(asset_ids),
            "files_removed": removed}


@router.post("/projects/{project_id}/restore", response_model=ProjectOut)
async def restore_project(project_id: str, s: AsyncSession = Depends(get_session)):
    p = await s.get(Project, project_id)
    if p is None:
        raise not_found("项目")
    p.deleted_at = None
    await s.commit()
    return p


@router.get("/projects/{project_id}/scenes", response_model=list[SceneOut])
async def list_scenes(project_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    scenes = (await s.execute(select(Scene).where(Scene.project_id == project_id).order_by(Scene.order))).scalars().all()
    scene_ids = [sc.id for sc in scenes]
    rows = (await s.execute(
        select(Shot, Asset).outerjoin(Take, Take.id == Shot.selected_take_id)
        .outerjoin(Asset, Asset.id == Take.output_asset_id)
        .where(Shot.scene_id.in_(scene_ids)).order_by(Shot.order)
    )).all() if scenes else []
    counts = dict((await s.execute(
        select(Take.shot_id, func.count()).join(Shot, Shot.id == Take.shot_id)
        .where(Shot.scene_id.in_(scene_ids)).group_by(Take.shot_id)
    )).all()) if scenes else {}
    # 镜头标着「生成中」时按 Take 的实际情况显示：有在跑 → 生成中；只有排队 → 排队中；都结束了且最近一条失败 → 失败
    gen_ids = [sh.id for sh, _ in rows if sh.status == "generating"]
    takes_by_shot: dict[str, list[str]] = {}
    if gen_ids:
        for sid, st in (await s.execute(select(Take.shot_id, Take.status).where(Take.shot_id.in_(gen_ids))
                                        .order_by(Take.number))).all():
            takes_by_shot.setdefault(sid, []).append(st)
    sel_ids = [sh.selected_take_id for sh, _ in rows if sh.selected_take_id]
    trims = {tid: (ti, to) for tid, ti, to in (await s.execute(
        select(Take.id, Take.trim_in, Take.trim_out).where(Take.id.in_(sel_ids))
    )).all()} if sel_ids else {}
    by_scene: dict[str, list[ShotOut]] = {}
    for sh, a in rows:
        item = ShotOut.model_validate(sh)
        sts = takes_by_shot.get(sh.id)
        if sts:
            if "running" in sts:
                item.status = "generating"
            elif "queued" in sts:
                item.status = "queued"          # 只有排队、还没开始跑
            elif sts[-1] == "failed":
                item.status = "failed"
        if a is not None:
            item.selected_url = state.storage.url(a.storage_key)
            item.selected_kind = a.kind
            item.selected_duration = a.duration
            item.selected_thumb = item.selected_url if a.kind == "image" else f"/api/v1/assets/{a.id}/thumb"
            item.selected_trim_in, item.selected_trim_out = trims.get(sh.selected_take_id, (None, None))
        item.take_count = counts.get(sh.id, 0)
        by_scene.setdefault(sh.scene_id, []).append(item)
    out = []
    for sc in scenes:
        item = SceneOut.model_validate(sc)
        item.shots = by_scene.get(sc.id, [])
        out.append(item)
    return out


@router.post("/projects/{project_id}/scenes", response_model=SceneOut, status_code=201)
async def create_scene(project_id: str, body: SceneCreate, s: AsyncSession = Depends(get_session)):
    if await s.get(Project, project_id) is None:
        raise not_found("项目")
    order = (await s.execute(select(func.count()).select_from(Scene).where(Scene.project_id == project_id))).scalar()
    sc = Scene(project_id=project_id, order=order, **body.model_dump())
    s.add(sc)
    await s.commit()
    return SceneOut.model_validate(sc)


@router.post("/projects/{project_id}/shots", response_model=ShotOut, status_code=201)
async def create_shot(project_id: str, body: ShotCreate, s: AsyncSession = Depends(get_session)):
    if await s.get(Project, project_id) is None:
        raise not_found("项目")
    data = body.model_dump()
    scene_id = data.pop("scene_id")
    after_id = data.pop("after_id")
    after = await s.get(Shot, after_id) if after_id else None
    if after_id and after is None:
        raise bad_request("找不到要接在后面的镜头")
    if after is not None:
        scene = await s.get(Scene, after.scene_id)
        if scene is None or scene.project_id != project_id:
            raise bad_request("after_id 不属于这个项目")
        later = (await s.execute(select(Shot).where(Shot.scene_id == scene.id, Shot.order > after.order))).scalars().all()
        for x in later:
            x.order += 1
        if not data["code"]:
            used = set((await s.execute(select(Shot.code).where(Shot.scene_id == scene.id))).scalars().all())
            base = after.code.rsplit("-", 1)[0] if after.code.rsplit("-", 1)[-1].isdigit() and "-" in after.code else after.code
            n = 2
            while f"{base}-{n}" in used:
                n += 1
            data["code"] = f"{base}-{n}"
        shot = Shot(scene_id=scene.id, order=after.order + 1, **data)
        s.add(shot)
        await s.commit()
        return shot
    if scene_id:
        scene = await s.get(Scene, scene_id)
        if scene is None or scene.project_id != project_id:
            raise bad_request("scene_id 不属于这个项目")
    else:
        scene = (await s.execute(select(Scene).where(Scene.project_id == project_id).order_by(Scene.order))).scalars().first()
        if scene is None:
            scene = Scene(project_id=project_id, order=0, code="1")
            s.add(scene)
            await s.flush()
    order = (await s.execute(select(func.count()).select_from(Shot).where(Shot.scene_id == scene.id))).scalar()
    if not data["code"]:
        data["code"] = f"S{order + 1:02d}"
    shot = Shot(scene_id=scene.id, order=order, **data)
    s.add(shot)
    await s.commit()
    return shot


@router.get("/shots/{shot_id}", response_model=ShotOut)
async def get_shot(shot_id: str, s: AsyncSession = Depends(get_session)):
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    return shot


@router.patch("/shots/{shot_id}", response_model=ShotOut)
async def update_shot(shot_id: str, body: ShotUpdate, s: AsyncSession = Depends(get_session)):
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    from app.importers.shotlist import LINKS

    data = body.model_dump(exclude_unset=True)
    for k in ("link", "start_state", "end_state"):
        if k in data and not (data[k] or "").strip():
            data[k] = None
    if data.get("link") and data["link"] not in LINKS:
        raise bad_request(f"接法只能是 {', '.join(LINKS)}")
    for k, v in data.items():
        setattr(shot, k, v)
    await s.commit()
    return shot


@router.patch("/scenes/{scene_id}", response_model=SceneOut)
async def update_scene(scene_id: str, body: SceneUpdate, s: AsyncSession = Depends(get_session)):
    """目前只能改这一场的场地设定（同场所有镜头共用）。"""
    sc = await s.get(Scene, scene_id)
    if sc is None:
        raise not_found("场")
    data = body.model_dump(exclude_unset=True)
    if data.get("location_entity_id") and await s.get(Entity, data["location_entity_id"]) is None:
        raise not_found("设定")
    for k, v in data.items():
        setattr(sc, k, v)
    await s.commit()
    return SceneOut.model_validate(sc)
