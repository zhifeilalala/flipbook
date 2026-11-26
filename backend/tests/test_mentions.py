from app.domain.mentions import normalize_slots, resolve_mentions
from app.providers.base import Capabilities


def item(name):
    return {"asset_id": name, "name": name}


def test_resolve_mentions():
    snap = {"reference": [item("A1 博士 · 三视图.png"), item("B1 原始森林全景.png")],
            "audio": [item("台词.wav")], "first_frame": [item("K2.png")]}
    p = "@[A1 博士 · 三视图] 站在 @[B1 原始森林全景] 前，说出 @[台词]，从 @[K2] 开始，@[没上传的] 不变"
    assert resolve_mentions(p, snap) == "图1 站在 图2 前，说出 音1，从 首帧 开始，没上传的 不变"
    assert resolve_mentions("无提及", snap) == "无提及"


def test_normalize_slots():
    pooled = Capabilities(slots={"reference": 6})
    old = {"character": [item("a")], "style": [item("b")], "reference": [item("c")]}
    assert [x["name"] for x in normalize_slots(old, pooled)["reference"]] == ["c", "a", "b"]
    legacy = Capabilities(slots={"character": 2})
    assert list(normalize_slots({"reference": [item("x")]}, legacy)) == ["character"]
    assert normalize_slots({"reference": []}, pooled) == {}


def test_entity_mentions():
    snap = {"reference": [{"name": "a.png", "entity_name": "博士"}, {"name": "b.png", "entity_name": "博士"},
                          {"name": "c.png"}]}
    assert resolve_mentions("@[博士] 和 @[c]", snap) == "图1、图2 和 图3"


def test_prev_tail_mention():
    snap = {"reference": [item("博士.png"), item("6-5-S03_T1_尾帧.png")]}
    assert resolve_mentions("@[上一镜尾帧] 里的位置不变，@[博士]", snap) == "图2 里的位置不变，图1"
    own = {"reference": [item("x_尾帧.png"), item("上一镜尾帧.png")]}
    assert resolve_mentions("@[上一镜尾帧]", own) == "图2"      # 自己传的同名图优先
    assert resolve_mentions("@[上一镜尾帧]", {"reference": [item("a.png")]}) == "上一镜尾帧"
