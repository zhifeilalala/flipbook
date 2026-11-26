"""参考素材的槽位换算和提示词里的 @ 提及。纯函数，不碰数据库。"""
from __future__ import annotations

import re
from pathlib import PurePath

from app.providers.base import Capabilities

POOLED = ("character", "location", "style")
PREV_TAIL = "上一镜尾帧"   # 接戏镜头的提示词里用 @[上一镜尾帧] 指上一镜结尾的画面


def normalize_slots(snap: dict[str, list], caps: Capabilities) -> dict[str, list]:
    """界面里参考图统一放在 reference；老数据可能在 character/location/style。
    按模型支持的槽位互相换算：模型只认 reference 就并进去，模型只认 character 就挪过去。"""
    out = {k: list(v) for k, v in snap.items() if v}
    has_ref = caps.slots.get("reference", 0) > 0
    if has_ref:
        for s in POOLED:
            if s in out and caps.slots.get(s, 0) == 0:
                out.setdefault("reference", []).extend(out.pop(s))
    elif "reference" in out and caps.slots.get("character", 0) > 0:
        out["character"] = out.pop("reference") + out.get("character", [])
    return out


_MENTION = re.compile(r"@\[([^\]\n]+)\]")
_LABELS = {"reference": "图", "character": "图", "location": "图", "style": "图", "audio": "音", "motion": "视"}


def mention_labels(snap: dict[str, list[dict]]) -> dict[str, str]:
    """素材名 → 发给模型时的叫法：参考图按顺序叫 图1、图2…，音频 音1…，首尾帧叫 首帧 / 尾帧。"""
    labels: dict[str, str] = {}
    counters: dict[str, int] = {}
    group: dict[str, list[str]] = {}
    order = ["reference", *POOLED, "audio", "motion", "first_frame", "last_frame"]
    for slot in order:
        for it in snap.get(slot, []):
            if slot in ("first_frame", "last_frame"):
                label = "首帧" if slot == "first_frame" else "尾帧"
            else:
                prefix = _LABELS[slot]
                counters[prefix] = counters.get(prefix, 0) + 1
                label = f"{prefix}{counters[prefix]}"
            name = it.get("name") or ""
            for key in (name, PurePath(name).stem):
                if key:
                    labels.setdefault(key, label)
            ent = it.get("entity_name")
            if ent:   # 设定有几张图就叫几张：@博士 → 图1、图2
                group.setdefault(ent, []).append(label)
    for ent, ls in group.items():
        labels.setdefault(ent, "、".join(ls))
    # @[上一镜尾帧]：没有叫这个名字的图时，指向参考图里从成片截的尾帧（文件名以「_尾帧」结尾，比如 6-5-S03_T1_尾帧.png）
    if PREV_TAIL not in labels:
        for slot in order:
            if slot in ("audio", "motion"):
                continue
            hit = next((it for it in snap.get(slot, []) if PurePath(it.get("name") or "").stem.endswith("尾帧")), None)
            if hit:
                stem = PurePath(hit["name"]).stem
                labels[PREV_TAIL] = labels.get(hit["name"]) or labels.get(stem, PREV_TAIL)
                break
    return labels


def resolve_mentions(prompt: str, snap: dict[str, list[dict]]) -> str:
    """把提示词里的 @[素材名] 换成模型看得懂的「图2」；没在这次参考里的素材，只留名字。"""
    labels = mention_labels(snap)
    return _MENTION.sub(lambda m: labels.get(m.group(1).strip(), m.group(1).strip()), prompt)
