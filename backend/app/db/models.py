"""数据表。字段与架构文档「数据模型」一节一致。

第一版用 create_all 建表，新增的列由 session.add_missing_columns 补上；
表结构稳定后换成 Alembic 迁移。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def new_id() -> str:
    return str(uuid.uuid4())


def now() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSON, list[Any]: JSON}


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class Project(TimestampMixin, Base):
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    owner: Mapped[str] = mapped_column(String(64), default="me")
    name: Mapped[str] = mapped_column(String(200))
    aspect: Mapped[str] = mapped_column(String(16), default="16:9")
    style_lock: Mapped[dict[str, Any]] = mapped_column(default=dict)
    status: Mapped[str] = mapped_column(String(32), default="active")
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Scene(TimestampMixin, Base):
    __tablename__ = "scenes"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    order: Mapped[int] = mapped_column(Integer, default=0)
    code: Mapped[str] = mapped_column(String(32), default="")
    heading: Mapped[str] = mapped_column(String(300), default="")
    time: Mapped[str] = mapped_column(String(32), default="")
    interior: Mapped[bool | None] = mapped_column(nullable=True)
    location_entity_id: Mapped[str | None] = mapped_column(ForeignKey("entities.id"), nullable=True)


class Shot(TimestampMixin, Base):
    __tablename__ = "shots"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    scene_id: Mapped[str] = mapped_column(ForeignKey("scenes.id"), index=True)
    order: Mapped[int] = mapped_column(Integer, default=0)
    code: Mapped[str] = mapped_column(String(32), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    camera: Mapped[str] = mapped_column(String(200), default="")
    dialogue: Mapped[list[Any]] = mapped_column(default=list)
    characters: Mapped[list[Any] | None] = mapped_column(JSON, nullable=True, default=list)  # 出场角色名
    props: Mapped[list[Any] | None] = mapped_column(JSON, nullable=True, default=list)       # 要用到的道具名
    styles: Mapped[list[Any] | None] = mapped_column(JSON, nullable=True, default=list)      # 要用到的风格 / 版式设定名（空镜、字幕卡、抽象画面靠它参考）
    sfx: Mapped[str] = mapped_column(Text, default="")
    prompt: Mapped[str] = mapped_column(Text, default="")                  # 视频提示词
    image_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)  # 画面（首帧 / 关键帧图）提示词
    end_image_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)  # 尾帧图提示词（首尾帧镜头用）
    # 生成方式：{"mode": first_last 首尾帧 / first 首帧 / reference 参考生视频 / text 文生,
    #           "assets": 用哪些素材的说明, "seconds": 生成时长}，见 app.domain.shots.GenerationIn
    generation: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    negative: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 和上一镜怎么接：continuous 动作连续 / match 同一时刻换机位 / cut 同场跳切 / new 换场或时间跳跃
    # continuous、match 要把上一镜的尾帧放进参考图，提示词里写 @[上一镜尾帧]
    link: Mapped[str | None] = mapped_column(String(16), nullable=True)
    start_state: Mapped[str | None] = mapped_column(Text, nullable=True)   # 开始时：谁在哪、朝向、手里拿什么、门窗车灯等状态
    end_state: Mapped[str | None] = mapped_column(Text, nullable=True)     # 结束时这些变成什么样（下一镜的开始状态要和它一致）
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    # 画面来源：ai（默认，空着也算）/ ui 界面动画 / post 后期包装 / reuse 复用别的镜头，见 app.domain.sources
    source: Mapped[str | None] = mapped_column(String(16), nullable=True, default="ai")
    reuse_of: Mapped[str | None] = mapped_column(String(36), nullable=True)   # 复用哪个镜头（Shot.id）
    status: Mapped[str] = mapped_column(String(32), default="pending")
    selected_take_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ShotStep(Base):
    __tablename__ = "shot_steps"
    __table_args__ = (UniqueConstraint("shot_id", "kind"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shot_id: Mapped[str] = mapped_column(ForeignKey("shots.id"), index=True)
    kind: Mapped[str] = mapped_column(String(32))  # prompt / keyframe / video / voice / sfx
    status: Mapped[str] = mapped_column(String(32), default="pending")


class Take(TimestampMixin, Base):
    __tablename__ = "takes"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shot_id: Mapped[str] = mapped_column(ForeignKey("shots.id"), index=True)
    number: Mapped[int] = mapped_column(Integer, default=1)  # 界面上的 T1、T2…
    step_kind: Mapped[str] = mapped_column(String(32), default="video")
    provider: Mapped[str] = mapped_column(String(64))
    workflow_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    params: Mapped[dict[str, Any]] = mapped_column(default=dict)  # 完整请求快照，含槽位
    seed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="queued")
    job_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    output_asset_id: Mapped[str | None] = mapped_column(ForeignKey("assets.id"), nullable=True)
    # 粗剪：只用成片里的这一段（秒）。不改文件，空着就是从头到尾
    trim_in: Mapped[float | None] = mapped_column(Float, nullable=True)
    trim_out: Mapped[float | None] = mapped_column(Float, nullable=True)


class Asset(TimestampMixin, Base):
    __tablename__ = "assets"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    hash: Mapped[str] = mapped_column(String(64), index=True)
    storage_key: Mapped[str] = mapped_column(String(300))
    kind: Mapped[str] = mapped_column(String(16))  # image / video / audio / doc
    mime: Mapped[str] = mapped_column(String(100))
    size: Mapped[int] = mapped_column(Integer, default=0)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    source: Mapped[str] = mapped_column(String(16), default="upload")  # upload / generated / import / frame（从成片截的帧）
    name: Mapped[str] = mapped_column(String(300), default="")
    tags: Mapped[list[Any]] = mapped_column(default=list)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AssetDerivative(Base):
    __tablename__ = "asset_derivatives"
    asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16), primary_key=True)  # thumb / proxy / waveform
    storage_key: Mapped[str] = mapped_column(String(300))


class Entity(TimestampMixin, Base):
    __tablename__ = "entities"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    kind: Mapped[str] = mapped_column(String(16))  # character / location / style / prop
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    image_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)  # 设定图提示词（角色版 / 场景图 / 道具图）
    version: Mapped[int] = mapped_column(Integer, default=1)


class EntityAsset(Base):
    __tablename__ = "entity_assets"
    entity_id: Mapped[str] = mapped_column(ForeignKey("entities.id"), primary_key=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(32), default="")
    order: Mapped[int] = mapped_column(Integer, default=0)


class ShotInput(Base):
    __tablename__ = "shot_inputs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shot_id: Mapped[str] = mapped_column(ForeignKey("shots.id"), index=True)
    step_kind: Mapped[str] = mapped_column(String(32), default="video")
    slot: Mapped[str] = mapped_column(String(32))
    asset_id: Mapped[str | None] = mapped_column(ForeignKey("assets.id"), nullable=True)
    entity_id: Mapped[str | None] = mapped_column(ForeignKey("entities.id"), nullable=True)
    order: Mapped[int] = mapped_column(Integer, default=0)


class Lineage(Base):
    __tablename__ = "lineage"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    child_asset_id: Mapped[str] = mapped_column(ForeignKey("assets.id"), index=True)
    parent_asset_id: Mapped[str | None] = mapped_column(ForeignKey("assets.id"), nullable=True)
    parent_entity_id: Mapped[str | None] = mapped_column(ForeignKey("entities.id"), nullable=True)
    role: Mapped[str] = mapped_column(String(32), default="")
    take_id: Mapped[str | None] = mapped_column(ForeignKey("takes.id"), nullable=True)


class Job(TimestampMixin, Base):
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(16))  # generate / export / media
    provider: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    payload: Mapped[dict[str, Any]] = mapped_column(default=dict)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    progress: Mapped[float | None] = mapped_column(Float, nullable=True)
    external_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    next_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Credential(TimestampMixin, Base):
    """一把密钥（API Token）。几个模型可以共用同一把。明文只在后端内存里出现。"""

    __tablename__ = "credentials"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(32))          # aigate / jimeng / kling …
    name: Mapped[str] = mapped_column(String(100))
    secret_enc: Mapped[str] = mapped_column(Text)
    hint: Mapped[str] = mapped_column(String(16), default="")   # 末尾 4 位，界面上显示
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProviderConfig(TimestampMixin, Base):
    """一个可选的模型连接。id 也写在 Take.provider 里，所以创建后不改。"""

    __tablename__ = "provider_configs"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    adapter: Mapped[str] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(100))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    credential_id: Mapped[str | None] = mapped_column(ForeignKey("credentials.id"), nullable=True)
    settings: Mapped[dict[str, Any]] = mapped_column(default=dict)
    order: Mapped[int] = mapped_column(Integer, default=0)
