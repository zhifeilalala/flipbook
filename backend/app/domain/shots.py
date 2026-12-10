"""镜头的取值范围：和上一镜的接法、生成方式。"""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, field_validator

# 镜头和上一镜的接法。continuous / match 需要上一镜的尾帧当参考图（提示词里写 @[上一镜尾帧]）
LINKS = {
    "continuous": "动作连续",
    "match": "同一时刻换机位",
    "cut": "同场跳切",
    "new": "换场",
}

# 这一镜怎么生成（视频模型的输入方式）
GENERATION_MODES = {
    "first_last": "首尾帧",
    "first": "首帧",
    "reference": "参考生视频",
    "text": "文生",
}
GENERATION_ALIASES = {v: k for k, v in GENERATION_MODES.items()} | {
    "首尾帧生视频": "first_last", "首帧生视频": "first", "图生视频": "first", "全参考": "reference",
    "文生视频": "text", "i2v": "first", "r2v": "reference", "t2v": "text",
}


def normalize_generation_mode(v: Any) -> Any:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, str):
        s = re.sub(r"[\s/·-]+", "", v.strip().lower())
        return s if s in GENERATION_MODES else GENERATION_ALIASES.get(s, v.strip())
    return v


class GenerationIn(BaseModel):
    """生成方式。mode：first_last 首尾帧 / first 首帧 / reference 参考生视频 / text 文生；
    assets：用哪些素材（首帧怎么做、尾帧怎么做、挂哪些定妆图 / 底板）；seconds：生成时长（可以比成片 duration 长）"""
    model_config = ConfigDict(extra="ignore")

    mode: Literal["first_last", "first", "reference", "text"] | None = None
    assets: str = ""
    seconds: float | None = None

    @field_validator("mode", mode="before")
    @classmethod
    def _mode(cls, v: Any) -> Any:
        return normalize_generation_mode(v)

    @field_validator("assets", mode="before")
    @classmethod
    def _assets(cls, v: Any) -> Any:
        if v is None:
            return ""
        if isinstance(v, list):
            return "；".join(str(x) for x in v if x)
        return v
