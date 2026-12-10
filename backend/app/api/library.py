"""素材库：设定资产（角色 / 场景 / 风格 / 道具）、原始资产的整理、来历。"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.assets import asset_out
from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import AssetOut
from app.db.models import Asset, Entity, EntityAsset, Lineage, Project, Scene, Shot, ShotInput, Take
from app.state import AppState

router = APIRouter(tags=["library"])

KINDS = {"character": "角色", "location": "场景", "style": "风格", "prop": "道具"}
ROLES = {"main": "主图", "front": "正面", "side": "侧面", "back": "背面", "expression": "表情",
         "full": "全身", "detail": "细节", "other": "其他"}


# ---------------- 设定资产 ----------------

class EntityImage(BaseModel):
    asset: AssetOut
    role: str
    order: int


class EntityOut(BaseModel):
    id: str
    project_id: str | None
    kind: str
    name: str
    description: str
    image_prompt: str | None = None
    version: int
    created_at: datetime
    updated_at: datetime
    cover_url: str | None = None
    images: list[EntityImage] = Field(default_factory=list)
    shot_count: int = 0           # 分镜里写了这个角色 / 在参考里用了它的镜头数


class EntityIn(BaseModel):
    kind: str
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    image_prompt: str | None = None
    project_id: str | None = None


class EntityPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=200)
    description: str | None = None
    image_prompt: str | None = None
    kind: str | None = None
    project_id: str | None = None
    move_scope: bool = False      # true 时才按 project_id 改范围（null = 提升为全局）


class EntityImagesIn(BaseModel):
    images: list[dict[str, Any]]  # [{asset_id, role}] 按顺序，第一张是封面


async def _entity_out(s: AsyncSession, state: AppState, entities: list[Entity]) -> list[EntityOut]:
    if not entities:
        return []
    ids = [e.id for e in entities]
    rows = (await s.execute(
        select(EntityAsset, Asset).join(Asset, Asset.id == EntityAsset.asset_id)
        .where(EntityAsset.entity_id.in_(ids), Asset.deleted_at.is_(None)).order_by(EntityAsset.order)
    )).all()
    imgs: dict[str, list[EntityImage]] = {}
    for ea, a in rows:
        imgs.setdefault(ea.entity_id, []).append(EntityImage(asset=asset_out(a, state), role=ea.role, order=ea.order))
    refs: dict[str, set[str]] = {}
    for eid, sid in (await s.execute(select(ShotInput.entity_id, ShotInput.shot_id).where(ShotInput.entity_id.in_(ids)))).all():
        refs.setdefault(eid, set()).add(sid)
    named = await _named_shots(s, entities)
    out = []
    for e in entities:
        o = EntityOut.model_validate(e, from_attributes=True)
        o.images = imgs.get(e.id, [])
        o.cover_url = o.images[0].asset.thumb_url if o.images else None
        # 参考里放了它 + 分镜里写到它，同一个镜头只算一次（跟设定面板里列出来的一致）
        o.shot_count = len(refs.get(e.id, set()) | named.get(e.id, set()))
        out.append(o)
    return out


def _is_named(e: Entity, shot: Shot, location_id: str | None) -> bool:
    """分镜里写到了这个设定：角色 / 道具 / 风格按名字，场地看这一场挂的是不是它。"""
    return (e.kind == "character" and e.name in (shot.characters or [])) \
        or (e.kind == "prop" and e.name in (shot.props or [])) \
        or (e.kind == "style" and e.name in (shot.styles or [])) \
        or (e.kind == "location" and location_id == e.id)


async def _named_shots(s: AsyncSession, entities: list[Entity]) -> dict[str, set[str]]:
    """每个设定在分镜里被写到的镜头 id。只看设定所在项目的镜头；全局设定只认场地。"""
    pids = {e.project_id for e in entities if e.project_id}
    loc_ids = [e.id for e in entities if e.kind == "location"]
    if not pids and not loc_ids:
        return {}
    cond = Scene.project_id.in_(pids)
    if loc_ids:
        cond = or_(cond, Scene.location_entity_id.in_(loc_ids))
    rows = (await s.execute(select(Shot, Scene.location_entity_id, Scene.project_id)
                            .join(Scene, Scene.id == Shot.scene_id).where(cond))).all()
    out: dict[str, set[str]] = {}
    for e in entities:
        for sh, loc, pid in rows:
            if (e.project_id and pid != e.project_id) or (not e.project_id and e.kind != "location"):
                continue
            if _is_named(e, sh, loc):
                out.setdefault(e.id, set()).add(sh.id)
    return out


@router.get("/entities", response_model=list[EntityOut])
async def list_entities(project_id: str | None = None, kind: str | None = None, scope: str = "all", q: str | None = None,
                        s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """scope：project = 只看本项目；global = 只看全局；all = 本项目 + 全局（镜头里选素材时用）。"""
    stmt = select(Entity)
    if scope == "global":
        stmt = stmt.where(Entity.project_id.is_(None))
    elif scope == "project" and project_id:
        stmt = stmt.where(Entity.project_id == project_id)
    elif project_id:
        stmt = stmt.where(or_(Entity.project_id == project_id, Entity.project_id.is_(None)))
    elif scope == "project":
        return []          # 没有项目时「本项目」是空的
    if kind:
        stmt = stmt.where(Entity.kind == kind)
    if q:
        stmt = stmt.where(or_(Entity.name.contains(q), Entity.description.contains(q)))
    rows = (await s.execute(stmt.order_by(Entity.kind, Entity.name))).scalars().all()
    return await _entity_out(s, state, list(rows))


@router.post("/entities", response_model=EntityOut, status_code=201)
async def create_entity(body: EntityIn, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    if body.kind not in KINDS:
        raise bad_request(f"类型只能是：{'、'.join(KINDS.values())}")
    e = Entity(kind=body.kind, name=body.name.strip(), description=body.description,
               image_prompt=body.image_prompt or None, project_id=body.project_id)
    s.add(e)
    await s.commit()
    return (await _entity_out(s, state, [e]))[0]


@router.get("/entities/{entity_id}", response_model=EntityOut)
async def get_entity(entity_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    e = await s.get(Entity, entity_id)
    if e is None:
        raise not_found("设定")
    return (await _entity_out(s, state, [e]))[0]


class EntityShot(BaseModel):
    shot_id: str
    project_id: str
    code: str               # 0-1/S02
    description: str = ""
    in_refs: bool = False   # 镜头参考里放了它
    named: bool = False     # 分镜里写到了它（出场角色 / 道具 / 这一场的场地）


@router.get("/entities/{entity_id}/shots", response_model=list[EntityShot])
async def entity_shots(entity_id: str, s: AsyncSession = Depends(get_session)):
    """用到这个设定的镜头，按场次顺序；设定面板里点了跳过去。"""
    e = await s.get(Entity, entity_id)
    if e is None:
        raise not_found("设定")
    stmt = select(Shot, Scene).join(Scene, Scene.id == Shot.scene_id)
    if e.project_id:
        stmt = stmt.where(Scene.project_id == e.project_id)
    ref_ids = set((await s.execute(select(ShotInput.shot_id).where(ShotInput.entity_id == entity_id))).scalars().all())
    if not e.project_id:   # 全局设定：只看参考里用了它的镜头所在的那些
        stmt = stmt.where(or_(Shot.id.in_(ref_ids), Scene.location_entity_id == entity_id))
    out = []
    for sh, sc in (await s.execute(stmt.order_by(Scene.order, Shot.order))).all():
        named = _is_named(e, sh, sc.location_entity_id)
        in_refs = sh.id in ref_ids
        if named or in_refs:
            out.append(EntityShot(shot_id=sh.id, project_id=sc.project_id, code=f"{sc.code}/{sh.code}",
                                  description=sh.description or "", in_refs=in_refs, named=named))
    return out


@router.patch("/entities/{entity_id}", response_model=EntityOut)
async def update_entity(entity_id: str, body: EntityPatch, s: AsyncSession = Depends(get_session),
                        state: AppState = Depends(get_state)):
    e = await s.get(Entity, entity_id)
    if e is None:
        raise not_found("设定")
    if body.name is not None:
        e.name = body.name.strip()
    if body.description is not None:
        e.description = body.description
    if body.image_prompt is not None:
        e.image_prompt = body.image_prompt or None
    if body.kind is not None:
        if body.kind not in KINDS:
            raise bad_request("类型不对")
        e.kind = body.kind
    if body.move_scope:
        e.project_id = body.project_id
    await s.commit()
    return (await _entity_out(s, state, [e]))[0]


@router.put("/entities/{entity_id}/images", response_model=EntityOut)
async def set_entity_images(entity_id: str, body: EntityImagesIn, s: AsyncSession = Depends(get_session),
                            state: AppState = Depends(get_state)):
    """整体替换设定的图片（顺序即排列，第一张是封面）。版本号 +1：老 Take 的参数里还记着当时用的图。"""
    e = await s.get(Entity, entity_id)
    if e is None:
        raise not_found("设定")
    for old in (await s.execute(select(EntityAsset).where(EntityAsset.entity_id == entity_id))).scalars().all():
        await s.delete(old)
    await s.flush()
    seen = set()
    for i, img in enumerate(body.images):
        aid = img.get("asset_id")
        if not aid or aid in seen:
            continue
        if await s.get(Asset, aid) is None:
            raise bad_request(f"找不到资产 {aid}")
        seen.add(aid)
        s.add(EntityAsset(entity_id=entity_id, asset_id=aid, role=img.get("role") or "other", order=i))
    e.version += 1
    await s.commit()
    return (await _entity_out(s, state, [e]))[0]


@router.delete("/entities/{entity_id}", status_code=204)
async def delete_entity(entity_id: str, s: AsyncSession = Depends(get_session)):
    """删除设定本身；它的图片资产保留在素材库里，镜头参考里引用它的地方一并移除。"""
    e = await s.get(Entity, entity_id)
    if e is None:
        raise not_found("设定")
    for row in (await s.execute(select(EntityAsset).where(EntityAsset.entity_id == entity_id))).scalars().all():
        await s.delete(row)
    for row in (await s.execute(select(ShotInput).where(ShotInput.entity_id == entity_id))).scalars().all():
        await s.delete(row)
    for sc in (await s.execute(select(Scene).where(Scene.location_entity_id == entity_id))).scalars().all():
        sc.location_entity_id = None
    await s.delete(e)
    await s.commit()


# ---------------- 原始资产的整理 ----------------

class AssetPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=300)
    tags: list[str] | None = None
    project_id: str | None = None
    move_scope: bool = False


@router.patch("/assets/{asset_id}", response_model=AssetOut)
async def update_asset(asset_id: str, body: AssetPatch, s: AsyncSession = Depends(get_session),
                       state: AppState = Depends(get_state)):
    a = await s.get(Asset, asset_id)
    if a is None or a.deleted_at:
        raise not_found("资产")
    if body.name is not None:
        a.name = body.name.strip()
    if body.tags is not None:
        a.tags = body.tags
    if body.move_scope:
        a.project_id = body.project_id
    await s.commit()
    return asset_out(a, state)


@router.delete("/assets/{asset_id}", status_code=204)
async def delete_asset(asset_id: str, s: AsyncSession = Depends(get_session)):
    """软删除：从素材库和镜头参考里拿掉。已生成的 Take 用到它的话，Take 本身还在。"""
    a = await s.get(Asset, asset_id)
    if a is None:
        raise not_found("资产")
    if (await s.execute(select(func.count()).select_from(Take).where(Take.output_asset_id == asset_id))).scalar():
        raise bad_request("这是某条 Take 的成片，删不掉；不想要的话在镜头里不选它就行", "in_use")
    a.deleted_at = datetime.now(timezone.utc)
    for row in (await s.execute(select(ShotInput).where(ShotInput.asset_id == asset_id))).scalars().all():
        await s.delete(row)
    for row in (await s.execute(select(EntityAsset).where(EntityAsset.asset_id == asset_id))).scalars().all():
        await s.delete(row)
    await s.commit()


class UsageItem(BaseModel):
    project_id: str
    project_name: str
    shot_id: str
    shot_code: str
    take_number: int | None = None
    take_id: str | None = None
    asset: AssetOut | None = None     # 来历里的那个资产（产物或参考）
    role: str = ""


class AssetDetail(BaseModel):
    asset: AssetOut
    generated_by: UsageItem | None = None        # 是哪条 Take 生成的
    inputs: list[UsageItem] = Field(default_factory=list)       # 生成它用了哪些参考
    used_by: list[UsageItem] = Field(default_factory=list)      # 哪些 Take 拿它当了参考
    referenced_in: list[UsageItem] = Field(default_factory=list)  # 哪些镜头的参考里放着它
    entities: list[dict[str, Any]] = Field(default_factory=list)  # 属于哪些设定


async def _take_ctx(s: AsyncSession, take_id: str) -> tuple[Take, Shot, Scene, Project] | None:
    row = (await s.execute(
        select(Take, Shot, Scene, Project).join(Shot, Shot.id == Take.shot_id).join(Scene, Scene.id == Shot.scene_id)
        .join(Project, Project.id == Scene.project_id).where(Take.id == take_id)
    )).first()
    return tuple(row) if row else None  # type: ignore[return-value]


@router.get("/assets/{asset_id}/detail", response_model=AssetDetail)
async def asset_detail(asset_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    a = await s.get(Asset, asset_id)
    if a is None:
        raise not_found("资产")
    d = AssetDetail(asset=asset_out(a, state))

    gen = (await s.execute(select(Take).where(Take.output_asset_id == asset_id))).scalars().first()
    if gen:
        ctx = await _take_ctx(s, gen.id)
        if ctx:
            t, sh, sc, p = ctx
            d.generated_by = UsageItem(project_id=p.id, project_name=p.name, shot_id=sh.id, shot_code=f"{sc.code}/{sh.code}",
                                       take_number=t.number, take_id=t.id, role=t.provider)
    for lin, parent in (await s.execute(
        select(Lineage, Asset).join(Asset, Asset.id == Lineage.parent_asset_id).where(Lineage.child_asset_id == asset_id)
    )).all():
        d.inputs.append(UsageItem(project_id="", project_name="", shot_id="", shot_code="", asset=asset_out(parent, state),
                                  role=lin.role))
    for lin, child in (await s.execute(
        select(Lineage, Asset).join(Asset, Asset.id == Lineage.child_asset_id).where(Lineage.parent_asset_id == asset_id)
    )).all():
        ctx = await _take_ctx(s, lin.take_id) if lin.take_id else None
        if ctx:
            t, sh, sc, p = ctx
            d.used_by.append(UsageItem(project_id=p.id, project_name=p.name, shot_id=sh.id, shot_code=f"{sc.code}/{sh.code}",
                                       take_number=t.number, take_id=t.id, asset=asset_out(child, state), role=lin.role))
    for si, sh, sc, p in (await s.execute(
        select(ShotInput, Shot, Scene, Project).join(Shot, Shot.id == ShotInput.shot_id).join(Scene, Scene.id == Shot.scene_id)
        .join(Project, Project.id == Scene.project_id).where(ShotInput.asset_id == asset_id)
    )).all():
        d.referenced_in.append(UsageItem(project_id=p.id, project_name=p.name, shot_id=sh.id,
                                         shot_code=f"{sc.code}/{sh.code}", role=si.slot))
    for ea, e in (await s.execute(
        select(EntityAsset, Entity).join(Entity, Entity.id == EntityAsset.entity_id).where(EntityAsset.asset_id == asset_id)
    )).all():
        d.entities.append({"id": e.id, "name": e.name, "kind": e.kind, "role": ea.role})
    return d


@router.get("/library/summary")
async def library_summary(project_id: str | None = None, scope: str = "project", s: AsyncSession = Depends(get_session)):
    """左侧分类的数量。"""
    def scoped(col):
        return col.is_(None) if scope == "global" else col == project_id

    ent = dict((await s.execute(select(Entity.kind, func.count()).where(scoped(Entity.project_id)).group_by(Entity.kind))).all())
    base = select(Asset.kind, func.count()).where(scoped(Asset.project_id), Asset.deleted_at.is_(None))
    raw = dict((await s.execute(base.group_by(Asset.kind))).all())
    generated = (await s.execute(select(func.count()).select_from(Asset)
                                 .where(scoped(Asset.project_id), Asset.deleted_at.is_(None), Asset.source == "generated"))).scalar()
    unfiled = (await s.execute(select(func.count()).select_from(Asset).where(
        scoped(Asset.project_id), Asset.deleted_at.is_(None),
        ~((Asset.source == "generated") & (Asset.kind == "video")),
        Asset.id.not_in(select(EntityAsset.asset_id))))).scalar()
    return {"entities": {k: ent.get(k, 0) for k in KINDS}, "assets": {k: raw.get(k, 0) for k in ("image", "video", "audio", "doc")},
            "all": sum(raw.values()), "unfiled": unfiled, "generated": generated, "kinds": KINDS, "roles": ROLES}


# ---------------- 镜头需要的素材 / 待补清单 ----------------

class NeedItem(BaseModel):
    kind: str
    name: str
    entity_id: str | None = None        # 素材库里还没有这个设定时为空
    image_count: int = 0
    cover_url: str | None = None
    in_refs: bool = False               # 已经放进这个镜头的参考了


async def _entities_by_name(s: AsyncSession, project_id: str) -> dict[tuple[str, str], Entity]:
    """(类型, 名字) → 设定。本项目的优先，其次全局的。"""
    rows = (await s.execute(select(Entity).where(or_(Entity.project_id == project_id, Entity.project_id.is_(None)))
                            .order_by(Entity.project_id.is_(None).desc()))).scalars().all()
    return {(e.kind, e.name): e for e in rows}   # 后写的覆盖前面的：本项目覆盖全局


async def _image_stats(s: AsyncSession, state: AppState, ids: list[str]) -> dict[str, tuple[int, str | None]]:
    if not ids:
        return {}
    out: dict[str, tuple[int, str | None]] = {}
    rows = (await s.execute(
        select(EntityAsset, Asset).join(Asset, Asset.id == EntityAsset.asset_id)
        .where(EntityAsset.entity_id.in_(ids), Asset.deleted_at.is_(None), Asset.kind == "image")
        .order_by(EntityAsset.order)
    )).all()
    for ea, a in rows:
        n, cover = out.get(ea.entity_id, (0, None))
        out[ea.entity_id] = (n + 1, cover or asset_out(a, state).thumb_url)
    return out


async def _input_entities(s: AsyncSession, shot_ids: list[str]) -> dict[str, list[tuple[str, str]]]:
    """镜头参考里直接放进来的设定（分镜没写、手动 / 批量加的，比如只在个别镜头出现的场景）：也算这个镜头用到的。"""
    if not shot_ids:
        return {}
    out: dict[str, list[tuple[str, str]]] = {}
    for sid, kind, name in (await s.execute(
        select(ShotInput.shot_id, Entity.kind, Entity.name).join(Entity, Entity.id == ShotInput.entity_id)
        .where(ShotInput.shot_id.in_(shot_ids), ShotInput.entity_id.is_not(None))
        .order_by(ShotInput.order)
    )).all():
        out.setdefault(sid, []).append((kind, name))
    return out


def _wanted(shot: Shot, scene: Scene, loc_name: str | None, extra: list[tuple[str, str]] | None = None) -> list[tuple[str, str]]:
    want: list[tuple[str, str]] = [("character", n) for n in (shot.characters or []) if n]
    if loc_name:
        want.append(("location", loc_name))
    want += [("prop", n) for n in (shot.props or []) if n]
    want += [("style", n) for n in (shot.styles or []) if n]
    want += extra or []
    seen, out = set(), []
    for w in want:
        if w not in seen:
            seen.add(w)
            out.append(w)
    return out


@router.get("/shots/{shot_id}/needs", response_model=list[NeedItem])
async def shot_needs(shot_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """分镜里写了的出场角色、场景、道具，以及它们在素材库里有没有图、放没放进参考。只是提示，不会自动放。"""
    shot = await s.get(Shot, shot_id)
    if shot is None:
        raise not_found("镜头")
    scene = await s.get(Scene, shot.scene_id)
    loc = await s.get(Entity, scene.location_entity_id) if scene and scene.location_entity_id else None
    by_name = await _entities_by_name(s, scene.project_id)
    want = _wanted(shot, scene, loc.name if loc else None, (await _input_entities(s, [shot_id])).get(shot_id))
    ents = [by_name.get(w) or (loc if w == ("location", loc.name if loc else None) else None) for w in want]
    stats = await _image_stats(s, state, [e.id for e in ents if e])
    in_refs = {row for (row,) in (await s.execute(
        select(ShotInput.entity_id).where(ShotInput.shot_id == shot_id, ShotInput.entity_id.is_not(None)))).all()}
    out = []
    for (kind, name), e in zip(want, ents):
        n, cover = stats.get(e.id, (0, None)) if e else (0, None)
        out.append(NeedItem(kind=kind, name=name, entity_id=e.id if e else None, image_count=n, cover_url=cover,
                            in_refs=bool(e and e.id in in_refs)))
    return out


class NeedsRow(BaseModel):
    kind: str
    name: str
    entity_id: str | None = None
    image_count: int = 0
    cover_url: str | None = None
    has_prompt: bool = False            # 写了设定图提示词，能一键生成（只有说明不算）
    shots: list[dict[str, str]] = Field(default_factory=list)   # [{id, code}]


class BareShot(BaseModel):
    id: str
    code: str                 # 场号/镜头号
    description: str = ""
    has_prompt: bool = False  # 写了画面提示词，能一键生成


@router.get("/library/bare-shots", response_model=list[BareShot])
async def bare_shots(project_id: str, s: AsyncSession = Depends(get_session)):
    """没有任何参考、分镜里也没写角色 / 场地 / 道具的镜头（空镜、字幕卡、抽象画面）。
    它们不会出现在待补清单的设定里，但生成时同样没东西可参考。已经选定成片的不算。"""
    from app.db.models import ShotInput

    has_inputs = set((await s.execute(select(ShotInput.shot_id).distinct())).scalars().all())
    rows = (await s.execute(
        select(Shot, Scene).join(Scene, Scene.id == Shot.scene_id).where(Scene.project_id == project_id)
        .order_by(Scene.order, Shot.order)
    )).all()
    out = []
    for shot, scene in rows:
        if shot.id in has_inputs or shot.selected_take_id or (shot.source or "ai") != "ai":
            continue   # 非 AI 镜头（界面动画、后期包装、复用）不用参考图
        if shot.characters or shot.props or shot.styles or scene.location_entity_id:
            continue   # 这些在待补清单里按设定补
        out.append(BareShot(id=shot.id, code=f"{scene.code}/{shot.code}", description=shot.description,
                            has_prompt=bool((shot.image_prompt or "").strip())))
    return out


@router.get("/library/needs", response_model=list[NeedsRow])
async def library_needs(project_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """待补清单：这个项目的分镜要用到哪些设定，各被哪些镜头用、缺不缺图。缺图的排前面。"""
    by_name = await _entities_by_name(s, project_id)
    rows = (await s.execute(
        select(Shot, Scene).join(Scene, Scene.id == Shot.scene_id).where(Scene.project_id == project_id)
        .order_by(Scene.order, Shot.order)
    )).all()
    loc_names = {e.id: e.name for e in by_name.values() if e.kind == "location"}
    for sc in {sc.location_entity_id for _, sc in rows if sc.location_entity_id} - set(loc_names):
        e = await s.get(Entity, sc)
        if e:
            loc_names[e.id] = e.name
            by_name.setdefault(("location", e.name), e)
    table: dict[tuple[str, str], NeedsRow] = {}
    extra = await _input_entities(s, [sh.id for sh, _ in rows])
    for shot, scene in rows:
        if (shot.source or "ai") != "ai":
            continue   # 非 AI 镜头不用设定图
        for kind, name in _wanted(shot, scene, loc_names.get(scene.location_entity_id or ""), extra.get(shot.id)):
            row = table.setdefault((kind, name), NeedsRow(kind=kind, name=name))
            row.shots.append({"id": shot.id, "code": f"{scene.code}/{shot.code}"})
    stats = await _image_stats(s, state, [e.id for k, e in by_name.items() if k in table])
    for key, row in table.items():
        e = by_name.get(key)
        if e:
            row.entity_id = e.id
            row.image_count, row.cover_url = stats.get(e.id, (0, None))
            row.has_prompt = bool((e.image_prompt or "").strip())
    order = {"character": 0, "location": 1, "prop": 2, "style": 3}
    return sorted(table.values(), key=lambda r: (r.image_count > 0, order.get(r.kind, 9), -len(r.shots)))
