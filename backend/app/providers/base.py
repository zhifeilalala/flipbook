"""模型适配器的统一接口。

所有模型都是「提交 → 查状态 → 取结果」这一个模式。
上传参考图不单独暴露，由各适配器在 submit 里自己处理。
"""
from __future__ import annotations

from enum import Enum
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

from pydantic import BaseModel, Field

# 槽位名：和界面、数据库里的 shot_inputs.slot 一致
# reference = 不分类的参考图（界面里统一叫「图1、图2…」）；character/location/style 留给素材库的设定
SLOTS = ("reference", "first_frame", "last_frame", "character", "location", "style", "motion", "audio")
STEP_KINDS = ("keyframe", "video", "voice", "sfx")


class Capabilities(BaseModel):
    step_kinds: set[str] = Field(default_factory=lambda: {"video"})
    slots: dict[str, int] = Field(default_factory=dict)   # 槽位 → 最多几个
    durations: list[float] = Field(default_factory=list)  # 空 = 不限制
    aspects: list[str] = Field(default_factory=list)      # 空 = 不限制
    max_parallel: int = 1
    requires: list[str] = Field(default_factory=list)      # 必须有内容的槽位，比如至少 1 张参考图


class ResolvedInput(BaseModel):
    """槽位里的一个输入，已经解析成具体文件。"""

    asset_id: str | None = None
    entity_id: str | None = None
    role: str | None = None          # 设定里的用途，如 front / side
    path: Path                       # 本地文件路径
    mime: str = "application/octet-stream"
    name: str = ""


class GenRequest(BaseModel):
    step_kind: str = "video"
    prompt: str = ""
    negative: str | None = None
    slots: dict[str, list[ResolvedInput]] = Field(default_factory=dict)
    duration: float | None = None
    aspect: str | None = None
    seed: int | None = None
    extra: dict[str, Any] = Field(default_factory=dict)


class State(str, Enum):
    queued = "queued"
    running = "running"
    done = "done"
    failed = "failed"
    canceled = "canceled"


class JobStatus(BaseModel):
    state: State
    progress: float | None = None     # 0~1
    message: str | None = None


class RemoteFile(BaseModel):
    url: str                          # http(s):// 或 file://
    filename: str
    headers: dict[str, str] = Field(default_factory=dict)
    kind: str | None = None           # video / image / audio，可选


class Health(BaseModel):
    ok: bool
    message: str = ""


class ProviderError(Exception):
    """外部模型返回的错误。retryable=False 时不重试。"""

    def __init__(self, message: str, *, retryable: bool = True, detail: Any = None):
        super().__init__(message)
        self.retryable = retryable
        self.detail = detail


@runtime_checkable
class Provider(Protocol):
    id: str
    name: str

    def capabilities(self) -> Capabilities: ...

    async def health(self) -> Health: ...

    async def submit(self, req: GenRequest) -> str: ...

    async def status(self, external_id: str) -> JobStatus: ...

    async def fetch(self, external_id: str) -> list[RemoteFile]: ...

    async def cancel(self, external_id: str) -> None: ...
