"""镜头的画面来源：AI 生成 / 界面动画 / 后期包装 / 复用。

- ai     交给模型生成（默认，数据库里空着也当 ai）
- ui     手机屏幕之类的界面动画，在别的软件里做好再上传回来
- post   黑屏字幕、人物卡、分屏、片名这类后期包装
- reuse  直接用别的镜头的画面（reuse_of 指向那个镜头）。自己没有选用的成片时，借用原镜头选用的那条

非 AI 镜头不进待补清单、不算「未生成」；上传做好的文件当它的 Take 就行。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Iterable

SOURCES = {"ai": "AI 生成", "ui": "界面动画", "post": "后期包装", "reuse": "复用"}
SOURCE_ALIASES = {v.replace(" ", ""): k for k, v in SOURCES.items()} | {
    "ai生成": "ai", "aigc": "ai", "生成": "ai", "ai": "ai",
    "界面": "ui", "手机界面": "ui", "屏幕": "ui", "录屏": "ui", "interface": "ui", "screen": "ui",
    "后期": "post", "包装": "post", "字幕卡": "post", "黑屏": "post", "片头": "post", "postproduction": "post",
    "复用": "reuse", "reused": "reuse", "reuse": "reuse",
}
_REUSE_HINT = re.compile(r"复用|reuse", re.I)


def normalize_source(v: Any) -> str | None:
    """容忍中文、大小写和「AI 生成（复用）」这种写法。认不出来的原样返回，让校验报错。"""
    if v is None:
        return None
    if not isinstance(v, str):
        return v
    s = re.sub(r"\s+", "", v).lower()
    if not s:
        return None
    if s in SOURCES:
        return s
    if _REUSE_HINT.search(s):
        return "reuse"
    s = re.sub(r"[（(].*?[)）]", "", s)
    return SOURCE_ALIASES.get(s, v.strip())


def is_ai(shot) -> bool:
    return (getattr(shot, "source", None) or "ai") == "ai"


def shot_label(scene_code: str, shot_code: str) -> str:
    """P03 + S18 → P03-S18；镜头号已经带场号（P03 + P03-18）就直接用 P03-18。"""
    if scene_code and shot_code.startswith(scene_code):
        return shot_code
    return "-".join(p for p in (scene_code, shot_code) if p)


def match_code(ref: str, scene_code: str, shot_code: str) -> bool:
    """「P03-18」「P03/18」「P03-P03-18」或单写镜头号，都能对上。"""
    r = re.sub(r"\s+", "", ref or "")
    if not r:
        return False
    cands = {shot_code, f"{scene_code}-{shot_code}", f"{scene_code}/{shot_code}", f"{scene_code}{shot_code}"}
    return r in cands


@dataclass
class Borrowed:
    """复用镜头从原镜头借来的成片。"""
    ref_shot: Any           # 原镜头 Shot
    ref_label: str          # 原镜头编号，界面上显示「用的是 P03-18 的画面」
    take: Any               # 原镜头选用的 Take
    asset: Any              # 那条 Take 的文件
    trim_in: float | None
    trim_out: float | None


async def borrowed_takes(s, shots: Iterable[Any], duration_of=None) -> dict[str, Borrowed]:
    """复用镜头（自己没选用成片的）→ 原镜头选用的成片。

    截取规则：从原镜头的入点开始，取复用镜头自己的分镜时长；没写时长就和原镜头的截取一样。
    """
    from sqlalchemy import select

    from app.db.models import Asset, Scene, Shot, Take

    want = {sh.id: sh.reuse_of for sh in shots
            if (sh.source or "ai") == "reuse" and sh.reuse_of and not sh.selected_take_id}
    if not want:
        return {}
    rows = (await s.execute(
        select(Shot, Scene.code, Take, Asset).join(Scene, Scene.id == Shot.scene_id)
        .join(Take, Take.id == Shot.selected_take_id).join(Asset, Asset.id == Take.output_asset_id)
        .where(Shot.id.in_(set(want.values())), Asset.deleted_at.is_(None))
    )).all()
    refs = {sh.id: (sh, code, t, a) for sh, code, t, a in rows}
    by_id = {sh.id: sh for sh in shots}
    out: dict[str, Borrowed] = {}
    for shot_id, ref_id in want.items():
        if ref_id not in refs:
            continue
        ref, code, t, a = refs[ref_id]
        tin, tout = t.trim_in, t.trim_out
        dur = by_id[shot_id].duration
        if a.kind == "video" and dur:
            start = tin or 0.0
            end = start + dur
            full = a.duration
            if tout is not None:
                end = min(end, tout)
            if full:
                end = min(end, full)
            tin, tout = start, max(start + 0.1, end)
        out[shot_id] = Borrowed(ref, shot_label(code, ref.code), t, a, tin, tout)
    return out
