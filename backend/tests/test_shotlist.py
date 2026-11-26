import json

import pytest

from app.importers.shotlist import ShotlistError, json_schema, parse_shotlist

DOC = {
    "format": "flipbook.shotlist/1",
    "project": {"name": "恐龙要取代人", "aspect": "16:9", "style": "16mm 胶片"},
    "characters": [{"name": "小北", "description": "少年"}],
    "locations": [{"name": "悬崖边"}],
    "scenes": [
        {"code": "1-1", "time": "日", "interior": False, "location": "悬崖边",
         "shots": [
             {"code": "S01", "description": "远景", "duration": 4},
             {"description": "甲虫啃叶", "dialogue": ["地面在动！"], "camera": None, "extra_field": 1},
         ]},
        {"shots": [{"description": "实验室"}]},
    ],
}


def test_parse_and_normalize():
    doc = parse_shotlist(DOC)
    assert doc.project.name == "恐龙要取代人"
    assert [s.code for s in doc.scenes[0].shots] == ["S01", "S02"]
    assert doc.scenes[1].code == "2" and doc.scenes[1].shots[0].code == "S01"
    assert doc.scenes[0].shots[1].dialogue[0].line == "地面在动！"
    assert doc.scenes[0].shots[1].camera == ""


def test_parse_text_with_code_fence():
    text = "```json\n" + json.dumps(DOC, ensure_ascii=False) + "\n```"
    assert len(parse_shotlist(text).scenes) == 2
    assert len(parse_shotlist(text.encode("utf-8-sig")).scenes) == 2


def test_minimal():
    doc = parse_shotlist({"scenes": [{"shots": [{"description": "x"}]}]})
    assert doc.project.name == "未命名项目" and doc.scenes[0].shots[0].code == "S01"


def test_errors_point_to_the_shot():
    bad = json.loads(json.dumps(DOC))
    bad["scenes"][0]["shots"][0]["duration"] = "四秒"
    with pytest.raises(ShotlistError) as e:
        parse_shotlist(bad)
    wheres = [p["where"] for p in e.value.problems]
    assert "第 1 场（1-1） 第 1 个镜头（S01） duration" in wheres
    assert "第 1 场" in str(e.value)


def test_other_errors():
    with pytest.raises(ShotlistError, match="不是合法的 JSON"):
        parse_shotlist("{oops")
    with pytest.raises(ShotlistError, match="不认识的格式"):
        parse_shotlist({"format": "other/2", "scenes": []})
    with pytest.raises(ShotlistError):
        parse_shotlist({"scenes": []})
    with pytest.raises(ShotlistError, match="最外层"):
        parse_shotlist("[1, 2]")


def test_schema():
    s = json_schema()
    assert s["title"].startswith("Flipbook") and "scenes" in s["required"]


def test_props_and_loose_names():
    doc = parse_shotlist({"props": [{"name": "打孔卡", "description": "IBM 打孔卡"}],
                          "scenes": [{"shots": [{"description": "x", "characters": [{"name": "博士"}], "props": None},
                                                {"description": "y", "props": ["打孔卡"]}]}]})
    assert doc.props[0].name == "打孔卡"
    assert doc.scenes[0].shots[0].characters == ["博士"] and doc.scenes[0].shots[0].props == []
    assert doc.scenes[0].shots[1].props == ["打孔卡"]


def test_prompt_only_patch_parses():
    doc = parse_shotlist({"scenes": [{"code": "1-1", "shots": [{"code": "S01", "prompt": "p", "image_prompt": "i"}]}]})
    sh = doc.scenes[0].shots[0]
    assert sh.description == "" and sh.image_prompt == "i" and "dialogue" not in sh.model_fields_set


def test_entity_image_prompt_parses():
    doc = parse_shotlist({
        "characters": [{"name": "博士", "description": "1976 年美国加州", "image_prompt": "角色设定图……"}],
        "locations": [{"name": "车库", "image_prompt": "空镜全景……"}],
        "props": [{"name": "木桌"}],
        "scenes": [{"shots": [{"description": "x"}]}],
    })
    assert doc.characters[0].image_prompt == "角色设定图……"
    assert doc.locations[0].image_prompt == "空镜全景……" and doc.locations[0].description == ""
    assert doc.props[0].image_prompt is None
    assert "image_prompt" in json_schema()["$defs"]["EntityIn"]["properties"]


def test_styles_parse():
    doc = parse_shotlist({"styles": [{"name": "字幕卡·白字黑底", "image_prompt": "黑底白字"}],
                          "scenes": [{"shots": [{"description": "x", "styles": [{"name": "字幕卡·白字黑底"}]},
                                                {"description": "y", "styles": None}]}]})
    assert doc.styles[0].image_prompt == "黑底白字"
    assert doc.scenes[0].shots[0].styles == ["字幕卡·白字黑底"] and doc.scenes[0].shots[1].styles == []


def test_link_and_states_parse():
    doc = parse_shotlist({"scenes": [{"shots": [
        {"description": "敲门", "link": "new", "end_state": "小北站在门外，门关着"},
        {"description": "开门", "link": "Continuous", "start_state": "小北站在门外，门关着"},
        {"description": "门内", "link": "同一时刻换机位"},
        {"description": "空", "link": ""},
    ]}]})
    shots = doc.scenes[0].shots
    assert [s.link for s in shots] == ["new", "continuous", "match", None]
    assert shots[1].start_state == shots[0].end_state
    with pytest.raises(ShotlistError) as e:
        parse_shotlist({"scenes": [{"shots": [{"description": "x", "link": "fade"}]}]})
    assert "第 1 个镜头" in str(e.value) and "只能是" in str(e.value)
