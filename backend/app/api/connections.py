"""「模型与密钥」管理接口。密钥明文只进不出：接口只返回末尾 4 位。"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bad_request, get_session, get_state, not_found
from app.db.models import Credential, ProviderConfig, Shot, ShotInput, Asset
from app.keystore import box_for, hint
from app.providers.aigate_studio import (
    SOURCES, FieldMapping, WorkflowField, auto_mapping, capabilities_for, fetch_app, guess_step_kind, parse_app,
    parse_app_id,
)
from app.providers.base import ProviderError
from app.providers.bailian_image import MODELS as BAILIAN_MODELS
from app.providers.registry import ADAPTERS, CATALOG, CREDENTIAL_HELP, CREDENTIAL_KINDS
from app.state import AppState

router = APIRouter(tags=["connections"])


def _box(state: AppState):
    return box_for(str(state.settings.resolve("./data/secret.key")))


# ---------------- 适配器目录 ----------------

@router.get("/adapters")
async def adapters():
    return {"adapters": CATALOG, "credential_kinds": CREDENTIAL_KINDS, "credential_help": CREDENTIAL_HELP,
            "aigate_sources": SOURCES,
            "bailian_models": [{"id": k, "label": v["label"], "refs": v["refs"], "note": v["note"]} for k, v in BAILIAN_MODELS.items()]}


@router.get("/workflows")
async def workflows(state: AppState = Depends(get_state)):
    """workflows/ 目录里的映射 YAML，给「自己的 ComfyUI」选用。"""
    d = state.settings.workflows_dir
    return sorted(p.stem for p in d.glob("*.yaml")) if d.exists() else []


# ---------------- 密钥 ----------------

class CredentialIn(BaseModel):
    kind: str = "aigate"
    name: str = Field(min_length=1, max_length=100)
    secret: str = Field(min_length=4)


class CredentialPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    secret: str | None = Field(None, min_length=4)


class CredentialOut(BaseModel):
    id: str
    kind: str
    name: str
    hint: str
    created_at: datetime
    updated_at: datetime
    last_used_at: datetime | None
    used_by: list[str] = Field(default_factory=list)


async def _used_by(s: AsyncSession) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for cid, name in (await s.execute(select(ProviderConfig.credential_id, ProviderConfig.name)
                                      .where(ProviderConfig.credential_id.is_not(None)))).all():
        out.setdefault(cid, []).append(name)
    return out


def _cred_out(c: Credential, used: dict[str, list[str]]) -> CredentialOut:
    return CredentialOut(id=c.id, kind=c.kind, name=c.name, hint=c.hint, created_at=c.created_at,
                         updated_at=c.updated_at, last_used_at=c.last_used_at, used_by=used.get(c.id, []))


@router.get("/credentials", response_model=list[CredentialOut])
async def list_credentials(s: AsyncSession = Depends(get_session)):
    used = await _used_by(s)
    rows = (await s.execute(select(Credential).order_by(Credential.created_at))).scalars().all()
    return [_cred_out(c, used) for c in rows]


@router.post("/credentials", response_model=CredentialOut, status_code=201)
async def create_credential(body: CredentialIn, s: AsyncSession = Depends(get_session),
                            state: AppState = Depends(get_state)):
    secret = _clean_secret(body.secret)
    c = Credential(kind=body.kind, name=body.name.strip(), secret_enc=_box(state).encrypt(secret), hint=hint(secret))
    s.add(c)
    await s.commit()
    return _cred_out(c, {})


@router.patch("/credentials/{cred_id}", response_model=CredentialOut)
async def update_credential(cred_id: str, body: CredentialPatch, s: AsyncSession = Depends(get_session),
                            state: AppState = Depends(get_state)):
    c = await s.get(Credential, cred_id)
    if c is None:
        raise not_found("密钥")
    if body.name is not None:
        c.name = body.name.strip()
    if body.secret is not None:
        secret = _clean_secret(body.secret)
        c.secret_enc, c.hint = _box(state).encrypt(secret), hint(secret)
    await s.commit()
    await state.registry.reload(state.sessionmaker)   # 换了密钥，正在用它的模型立刻生效
    return _cred_out(c, await _used_by(s))


@router.delete("/credentials/{cred_id}", status_code=204)
async def delete_credential(cred_id: str, s: AsyncSession = Depends(get_session)):
    c = await s.get(Credential, cred_id)
    if c is None:
        raise not_found("密钥")
    used = (await _used_by(s)).get(cred_id)
    if used:
        raise HTTPException(409, {"code": "in_use", "message": f"还有模型在用这把密钥：{'、'.join(used)}。先给它们换一把，或删掉这些模型。"})
    await s.delete(c)
    await s.commit()


def _clean_secret(v: str) -> str:
    v = v.strip()
    return v[7:].strip() if v.lower().startswith("bearer ") else v   # 有人会连 "Bearer " 一起粘贴


# ---------------- 模型 ----------------

class ProviderIn(BaseModel):
    id: str | None = None             # 不填就按名字生成
    adapter: str
    name: str = Field(min_length=1, max_length=100)
    enabled: bool = True
    credential_id: str | None = None
    settings: dict[str, Any] = Field(default_factory=dict)


class ProviderPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    enabled: bool | None = None
    credential_id: str | None = None
    settings: dict[str, Any] | None = None
    order: int | None = None


class ProviderConfigOut(BaseModel):
    id: str
    adapter: str
    adapter_label: str
    name: str
    enabled: bool
    credential_id: str | None
    credential_name: str | None
    settings: dict[str, Any]
    order: int
    error: str | None
    capabilities: dict[str, Any] | None
    take_count: int = 0


async def _config_out(s: AsyncSession, state: AppState, cfgs: list[ProviderConfig]) -> list[ProviderConfigOut]:
    from app.db.models import Take

    labels = {c["adapter"]: c["label"] for c in CATALOG}
    creds = {c.id: c.name for c in (await s.execute(select(Credential))).scalars().all()}
    counts = dict((await s.execute(select(Take.provider, func.count()).group_by(Take.provider))).all())
    out = []
    for c in cfgs:
        p = state.registry.providers.get(c.id)
        entry = state.registry.entries.get(c.id)
        out.append(ProviderConfigOut(
            id=c.id, adapter=c.adapter, adapter_label=labels.get(c.adapter, c.adapter), name=c.name,
            enabled=c.enabled, credential_id=c.credential_id, credential_name=creds.get(c.credential_id),
            settings=c.settings or {}, order=c.order, error=entry.error if entry else None,
            capabilities=p.capabilities().model_dump(mode="json") if p else None, take_count=counts.get(c.id, 0),
        ))
    return out


@router.get("/provider-configs", response_model=list[ProviderConfigOut])
async def list_configs(s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    cfgs = (await s.execute(select(ProviderConfig).order_by(ProviderConfig.order, ProviderConfig.created_at))).scalars().all()
    return await _config_out(s, state, list(cfgs))


async def _validate(s: AsyncSession, state: AppState, adapter: str, name: str, settings: dict, credential_id: str | None):
    """创建前试着实例化一次，配置有问题当场报出来。"""
    if adapter not in ADAPTERS:
        raise bad_request(f"未知的模型类型：{adapter}")
    need = next((c["credential"] for c in CATALOG if c["adapter"] == adapter), None)
    secret = None
    if credential_id:
        cred = await s.get(Credential, credential_id)
        if cred is None:
            raise bad_request("选的密钥不存在")
        secret = _box(state).decrypt(cred.secret_enc)
    elif need:
        raise bad_request("这种模型需要选一把密钥")
    try:
        ADAPTERS[adapter]("_check", name, dict(settings), secret, state.settings)
    except Exception as e:  # noqa: BLE001
        raise bad_request(f"配置不对：{e}") from e


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    return s[:40] or "model"


@router.post("/provider-configs", response_model=ProviderConfigOut, status_code=201)
async def create_config(body: ProviderIn, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    await _validate(s, state, body.adapter, body.name, body.settings, body.credential_id)
    base = body.id or f"{body.adapter}_{_slug(body.settings.get('app_id') or body.name)}"
    pid, n = base, 2
    while await s.get(ProviderConfig, pid):
        pid, n = f"{base}_{n}", n + 1
    order = (await s.execute(select(func.coalesce(func.max(ProviderConfig.order), -1)))).scalar() + 1
    c = ProviderConfig(id=pid, adapter=body.adapter, name=body.name.strip(), enabled=body.enabled,
                       credential_id=body.credential_id, settings=body.settings, order=order)
    s.add(c)
    await s.commit()
    await state.registry.reload(state.sessionmaker)
    return (await _config_out(s, state, [c]))[0]


@router.patch("/provider-configs/{pid}", response_model=ProviderConfigOut)
async def update_config(pid: str, body: ProviderPatch, s: AsyncSession = Depends(get_session),
                        state: AppState = Depends(get_state)):
    c = await s.get(ProviderConfig, pid)
    if c is None:
        raise not_found("模型")
    data = body.model_dump(exclude_unset=True)
    if "settings" in data or "credential_id" in data:
        await _validate(s, state, c.adapter, data.get("name", c.name), data.get("settings", c.settings),
                        data.get("credential_id", c.credential_id))
    for k, v in data.items():
        setattr(c, k, v)
    await s.commit()
    await state.registry.reload(state.sessionmaker)
    return (await _config_out(s, state, [c]))[0]


@router.delete("/provider-configs/{pid}", status_code=204)
async def delete_config(pid: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """删掉模型配置。已生成的 Take 和视频都保留，只是不能再用这个模型重跑。"""
    c = await s.get(ProviderConfig, pid)
    if c is None:
        raise not_found("模型")
    await s.delete(c)
    await s.commit()
    await state.registry.reload(state.sessionmaker)


@router.post("/provider-configs/{pid}/test")
async def test_config(pid: str, state: AppState = Depends(get_state)):
    """检查连接（不提交生成任务，不花钱）。"""
    try:
        p = state.registry.get(pid)
    except KeyError as e:
        return {"ok": False, "message": str(e)}
    try:
        h = await p.health()
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "message": str(e)}
    return {"ok": h.ok, "message": h.message}


# ---------------- aigate 工作流：按链接读取参数 ----------------

@router.get("/aigate/apps")
async def aigate_app(ref: str):
    """ref 可以是工作流页面链接或数字 ID。返回参数定义、自动映射和能力。"""
    try:
        app_id = parse_app_id(ref)
        data = await fetch_app(app_id)
    except (ValueError, ProviderError) as e:
        raise bad_request(str(e)) from e
    except Exception as e:  # noqa: BLE001 —— 网络问题
        raise bad_request(f"连不上 aigate：{e}") from e
    name, intro, fields = parse_app(data)
    mapping = auto_mapping(fields)
    step_kind = guess_step_kind(name, fields)
    return {
        "app_id": app_id, "name": name, "intro": intro,
        "image_url": ("https://studio.aigate.cc/api" + data["imageUrl"]) if data.get("imageUrl") else None,
        "fields": [f.model_dump(mode="json") for f in fields],
        "mapping": {k: m.model_dump(mode="json") for k, m in mapping.items()},
        "step_kind": step_kind,
        "capabilities": capabilities_for(fields, mapping, step_kind=step_kind).model_dump(mode="json"),
    }


class CapsPreview(BaseModel):
    fields: list[WorkflowField]
    mapping: dict[str, FieldMapping]
    step_kind: str = "video"


@router.post("/aigate/capabilities")
async def aigate_caps(body: CapsPreview):
    """界面改映射时实时预览：这样配，镜头里能放哪些参考。"""
    return capabilities_for(body.fields, body.mapping, step_kind=body.step_kind).model_dump(mode="json")


# ---------------- 镜头的参考槽位 ----------------

class InputsIn(BaseModel):
    step_kind: str = "video"
    slots: dict[str, list[str]]       # 槽位 → ["asset:<id>" | "entity:<id>" | 直接资产 id]，按顺序


@router.get("/shots/{shot_id}/inputs")
async def get_inputs(shot_id: str, step_kind: str = "video", s: AsyncSession = Depends(get_session),
                     state: AppState = Depends(get_state)):
    """每个槽位是一列条目：素材（type=asset）或设定（type=entity，生成时展开成它的全部图片）。"""
    from app.api.assets import asset_out
    from app.db.models import Entity, EntityAsset

    rows = (await s.execute(
        select(ShotInput).where(ShotInput.shot_id == shot_id, ShotInput.step_kind == step_kind)
        .order_by(ShotInput.slot, ShotInput.order)
    )).scalars().all()
    out: dict[str, list] = {}
    for si in rows:
        if si.asset_id:
            a = await s.get(Asset, si.asset_id)
            if a is None or a.deleted_at:
                continue
            ao = asset_out(a, state)
            out.setdefault(si.slot, []).append({"type": "asset", "id": a.id, "name": a.name, "kind": a.kind,
                                                "thumb_url": ao.thumb_url, "url": ao.url, "images": [ao]})
        elif si.entity_id:
            e = await s.get(Entity, si.entity_id)
            if e is None:
                continue
            imgs = [asset_out(a, state) for a in (await s.execute(
                select(Asset).join(EntityAsset, EntityAsset.asset_id == Asset.id)
                .where(EntityAsset.entity_id == e.id, Asset.kind == "image", Asset.deleted_at.is_(None))
                .order_by(EntityAsset.order)
            )).scalars().all()]
            out.setdefault(si.slot, []).append({"type": "entity", "id": e.id, "name": e.name, "kind": e.kind,
                                                "thumb_url": imgs[0].thumb_url if imgs else None,
                                                "url": imgs[0].url if imgs else None, "images": imgs})
    return out


@router.put("/shots/{shot_id}/inputs")
async def put_inputs(shot_id: str, body: InputsIn, s: AsyncSession = Depends(get_session),
                     state: AppState = Depends(get_state)):
    from app.db.models import Entity

    if await s.get(Shot, shot_id) is None:
        raise not_found("镜头")
    old = (await s.execute(select(ShotInput).where(ShotInput.shot_id == shot_id,
                                                   ShotInput.step_kind == body.step_kind))).scalars().all()
    for o in old:
        await s.delete(o)
    for slot, refs in body.slots.items():
        for i, ref in enumerate(refs):
            typ, _, rid = ref.partition(":") if ":" in ref else ("asset", "", ref)
            if typ == "entity":
                if await s.get(Entity, rid) is None:
                    raise bad_request(f"找不到设定 {rid}")
                s.add(ShotInput(shot_id=shot_id, step_kind=body.step_kind, slot=slot, entity_id=rid, order=i))
            else:
                if await s.get(Asset, rid) is None:
                    raise bad_request(f"找不到资产 {rid}")
                s.add(ShotInput(shot_id=shot_id, step_kind=body.step_kind, slot=slot, asset_id=rid, order=i))
    await s.commit()
    return await get_inputs(shot_id, body.step_kind, s, state)


@router.get("/provider-configs/{config_id}/recent")
async def recent_outputs(config_id: str, limit: int = 12, s: AsyncSession = Depends(get_session),
                         state: AppState = Depends(get_state)):
    """这个模型最近生成的成片，模型页里看效果用。"""
    from app.api.assets import asset_out
    from app.db.models import Project, Scene, Take

    rows = (await s.execute(
        select(Take, Asset, Shot, Scene, Project).join(Asset, Asset.id == Take.output_asset_id)
        .join(Shot, Shot.id == Take.shot_id).join(Scene, Scene.id == Shot.scene_id).join(Project, Project.id == Scene.project_id)
        .where(Take.provider == config_id, Take.status == "done", Asset.deleted_at.is_(None))
        .order_by(Take.created_at.desc()).limit(min(limit, 48))
    )).all()
    return [{"take_id": t.id, "number": t.number, "shot_id": sh.id, "shot_code": f"{sc.code}/{sh.code}",
             "project_id": p.id, "project_name": p.name, "created_at": t.created_at,
             "duration": t.params.get("duration"), "asset": asset_out(a, state)} for t, a, sh, sc, p in rows]
