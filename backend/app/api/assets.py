from __future__ import annotations

import shutil
import uuid

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import bad_request, get_session, get_state, not_found
from app.api.schemas import AssetOut
from app.db.models import Asset
from app.domain.assets import ingest_file
from app.state import AppState

router = APIRouter(tags=["assets"])


def asset_out(a: Asset, state: AppState) -> AssetOut:
    out = AssetOut.model_validate(a)
    out.url = state.storage.url(a.storage_key)
    out.thumb_url = out.url if a.kind == "image" else f"/api/v1/assets/{a.id}/thumb" if a.kind == "video" else None
    return out


@router.post("/assets", response_model=AssetOut, status_code=201)
async def upload_asset(file: UploadFile = File(...), project_id: str | None = Form(None),
                       s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    tmp_dir = state.settings.resolve("./data/tmp")
    tmp_dir.mkdir(parents=True, exist_ok=True)
    name = file.filename or "upload"
    tmp = tmp_dir / f"{uuid.uuid4().hex}_{name}"
    with open(tmp, "wb") as f:
        shutil.copyfileobj(file.file, f)
    asset = await ingest_file(s, state.storage, tmp, project_id=project_id or None, source="upload",
                              name=name, move=True)
    await s.commit()
    state.bus.publish("asset.ready", asset_id=asset.id)
    return asset_out(asset, state)


@router.get("/assets", response_model=list[AssetOut])
async def list_assets(project_id: str | None = None, kind: str | None = None, scope: str = "project",
                      q: str | None = None, source: str | None = None, unfiled: bool = False, limit: int = 200,
                      s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    stmt = select(Asset).where(Asset.deleted_at.is_(None))
    if scope == "global":
        stmt = stmt.where(Asset.project_id.is_(None))
    elif scope == "all" and project_id:
        from sqlalchemy import or_

        stmt = stmt.where(or_(Asset.project_id == project_id, Asset.project_id.is_(None)))
    elif project_id:
        stmt = stmt.where(Asset.project_id == project_id)
    else:
        return []          # 「本项目」但没有项目（比如项目刚删掉）：什么都不显示
    if kind:
        stmt = stmt.where(Asset.kind == kind)
    if source:
        stmt = stmt.where(Asset.source == source)
    if unfiled:
        # 未归类：没放进任何设定的文件（生成的视频成片有自己的分组，不算；生的图算，等着归类）
        from sqlalchemy import and_, not_

        from app.db.models import EntityAsset

        stmt = stmt.where(Asset.id.not_in(select(EntityAsset.asset_id)),
                          not_(and_(Asset.source == "generated", Asset.kind == "video")))
    if q:
        stmt = stmt.where(Asset.name.contains(q))
    rows = (await s.execute(stmt.order_by(Asset.created_at.desc()).limit(min(limit, 1000)))).scalars().all()
    return [asset_out(a, state) for a in rows]


@router.get("/assets/{asset_id}", response_model=AssetOut)
async def get_asset(asset_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    a = await s.get(Asset, asset_id)
    if a is None:
        raise not_found("资产")
    return asset_out(a, state)


@router.get("/assets/{asset_id}/thumb", include_in_schema=False)
async def asset_thumb(asset_id: str, s: AsyncSession = Depends(get_session), state: AppState = Depends(get_state)):
    """视频缩略图；第一次访问时生成（老视频也能补上）。"""
    from app.media.thumbs import ensure_video_thumb

    a = await s.get(Asset, asset_id)
    if a is None or a.kind != "video":
        raise not_found("缩略图")
    key = await ensure_video_thumb(state.storage, a.hash, state.storage.local_path(a.storage_key))
    if key is None:
        raise not_found("缩略图（需要 ffmpeg）")
    return FileResponse(state.storage.local_path(key), headers={"Cache-Control": "public, max-age=31536000, immutable"})


@router.get("/files/{key:path}", include_in_schema=False)
async def serve_file(key: str, state: AppState = Depends(get_state)):
    try:
        path = state.storage.local_path(key)
    except ValueError as e:
        raise bad_request(str(e)) from e
    if path is None or not path.exists():
        raise not_found("文件")
    return FileResponse(path)
