"""API 的请求与返回结构。前端类型会从 OpenAPI 生成，所以字段名就是前后端的约定。"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---- 项目 / 场 / 镜头 ----

class ProjectCreate(BaseModel):
    name: str
    aspect: str = "16:9"
    style_lock: dict[str, Any] = Field(default_factory=dict)


class ProjectUpdate(BaseModel):
    name: str | None = None
    aspect: str | None = None
    style_lock: dict[str, Any] | None = None
    status: str | None = None


class ProjectOut(ORM):
    id: str
    name: str
    aspect: str
    style_lock: dict[str, Any]
    status: str
    created_at: datetime
    updated_at: datetime
    # 首页卡片用的统计
    shot_count: int = 0
    selected_count: int = 0
    total_duration: float = 0
    cover_url: str | None = None


class SceneCreate(BaseModel):
    code: str = ""
    heading: str = ""
    time: str = ""
    interior: bool | None = None


class ShotCreate(BaseModel):
    scene_id: str | None = None   # 不填就放进项目的第一场（没有就自动建一场）
    after_id: str | None = None   # 插在这个镜头后面（同一场），编号接着它叫 S01-2 这样
    code: str = ""
    description: str = ""
    camera: str = ""
    prompt: str = ""
    negative: str | None = None
    duration: float | None = None
    sfx: str = ""
    dialogue: list[dict[str, Any]] = Field(default_factory=list)
    characters: list[str] = Field(default_factory=list)
    props: list[str] = Field(default_factory=list)
    start_state: str | None = None
    end_state: str | None = None


class ShotUpdate(BaseModel):
    code: str | None = None
    description: str | None = None
    camera: str | None = None
    prompt: str | None = None
    negative: str | None = None
    duration: float | None = None
    sfx: str | None = None
    dialogue: list[dict[str, Any]] | None = None
    characters: list[str] | None = None
    props: list[str] | None = None
    styles: list[str] | None = None
    link: str | None = None          # 传 "" 清掉
    start_state: str | None = None
    end_state: str | None = None
    end_image_prompt: str | None = None   # 传 "" 清掉
    generation: dict[str, Any] | None = None   # {"mode", "assets", "seconds"}
    status: str | None = None
    source: str | None = None        # ai / ui / post / reuse
    reuse_of: str | None = None      # 复用哪个镜头（Shot.id），传 "" 清掉


class SceneUpdate(BaseModel):
    code: str | None = None
    heading: str | None = None
    time: str | None = None
    interior: bool | None = None
    location_entity_id: str | None = None   # 传 null 就是去掉这场的场地设定


class SceneMove(BaseModel):
    index: int                              # 挪到第几个（从 0 数）


class ShotMove(BaseModel):
    scene_id: str | None = None             # 挪到哪一场，不填就是原来这场
    index: int                              # 在那一场里排第几个（从 0 数）


class ShotOut(ORM):
    id: str
    scene_id: str
    order: int
    code: str
    description: str
    camera: str
    prompt: str
    image_prompt: str | None = None
    end_image_prompt: str | None = None  # 尾帧图提示词（首尾帧镜头用）
    generation: dict[str, Any] | None = None   # 生成方式：mode first_last / first / reference / text，assets，seconds
    negative: str | None
    duration: float | None
    sfx: str
    dialogue: list[Any]
    characters: list[Any] | None = None
    props: list[Any] | None = None
    styles: list[Any] | None = None
    link: str | None = None
    start_state: str | None = None
    end_state: str | None = None
    source: str = "ai"                   # 画面来源：ai / ui 界面动画 / post 后期包装 / reuse 复用
    reuse_of: str | None = None          # 复用哪个镜头（Shot.id）
    reuse_label: str | None = None       # 那个镜头的编号，如 P03-18
    borrowed: bool = False               # selected_* 是从复用的原镜头借来的（自己没有选用的成片）

    @field_validator("source", mode="before")
    @classmethod
    def _source(cls, v: Any) -> Any:
        return v or "ai"          # 旧数据库里新加的列是空的
    status: str
    selected_take_id: str | None
    selected_url: str | None = None      # 选定 Take 的视频地址，列表缩略和胶片条用
    selected_kind: str | None = None     # video / image
    selected_duration: float | None = None   # 选定成片的实际时长（秒），粗剪时间线用
    selected_thumb: str | None = None    # 选定成片的缩略图
    selected_trim_in: float | None = None    # 粗剪里只用 [in, out] 这一段
    selected_trim_out: float | None = None
    take_count: int = 0


class SceneOut(ORM):
    id: str
    project_id: str
    order: int
    code: str
    heading: str
    time: str
    interior: bool | None
    shots: list[ShotOut] = Field(default_factory=list)


# ---- 资产 ----

class AssetOut(ORM):
    id: str
    project_id: str | None
    kind: str
    mime: str
    name: str
    size: int
    width: int | None
    height: int | None
    duration: float | None
    source: str
    tags: list[Any]
    created_at: datetime
    url: str = ""
    thumb_url: str | None = None      # 图片就是原图；视频是自动截的一帧；音频 / 文档没有


# ---- 生成 / Take / 任务 ----

class GenerateRequest(BaseModel):
    provider: str
    count: int = Field(1, ge=1, le=16)
    step_kind: str = "video"
    prompt: str | None = None        # 不填用镜头的 prompt，再没有就用描述
    negative: str | None = None
    duration: float | None = None
    aspect: str | None = None        # 不填用项目画幅
    seed: int | None = None          # 多条时依次 +1；不填随机
    slots: dict[str, list[str]] | None = None  # {"reference": [asset_id]}；不填用镜头保存的槽位
    mode: str | None = None          # reference / first_last / text，只做记录
    extra: dict[str, Any] = Field(default_factory=dict)


class TakeOut(ORM):
    id: str
    shot_id: str
    number: int
    step_kind: str
    provider: str
    workflow_version: str | None
    params: dict[str, Any]
    seed: int | None
    status: str
    job_id: str | None
    output_asset_id: str | None
    created_at: datetime
    trim_in: float | None = None
    trim_out: float | None = None
    output: AssetOut | None = None
    selected: bool = False
    progress: float | None = None        # 来自任务，0~1
    error_message: str | None = None


class TrimTake(BaseModel):
    trim_in: float | None = None     # 都传 null 就是还原成整段
    trim_out: float | None = None


class SelectTake(BaseModel):
    take_id: str | None   # None = 取消选定


class JobOut(ORM):
    id: str
    kind: str
    provider: str | None
    status: str
    progress: float | None
    external_id: str | None
    attempts: int
    error: dict[str, Any] | None
    payload: dict[str, Any]
    created_at: datetime
    updated_at: datetime
    label: str | None = None          # 「项目 · 场 / 镜头 · T3」，队列里显示
    project_id: str | None = None
    shot_id: str | None = None


# ---- 模型 ----

class ProviderOut(BaseModel):
    id: str
    name: str
    ok: bool
    message: str
    capabilities: dict[str, Any] | None = None
