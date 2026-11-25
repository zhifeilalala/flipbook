import json
from pathlib import Path

import pytest

from app.providers.aigate_studio import (
    FieldMapping, absolute, auto_mapping, build_input_params, capabilities_for, extract_files, extract_upload_url,
    guess_step_kind, parse_app, parse_app_id, parse_task,
)
from app.providers.base import GenRequest, ProviderError, State

APP = json.loads((Path(__file__).parent / "fixtures" / "aigate_app_1169699126753886208.json").read_text(encoding="utf-8"))


def setup():
    name, intro, fields = parse_app(APP)
    return name, fields, auto_mapping(fields)


def test_parse_app_id():
    assert parse_app_id("https://studio.aigate.cc/workflow?workflowId=1169699126753886208") == "1169699126753886208"
    assert parse_app_id(" 1169699126753886208 ") == "1169699126753886208"
    with pytest.raises(ValueError):
        parse_app_id("hello")


def test_parse_and_auto_mapping():
    name, fields, mapping = setup()
    assert name.startswith("大桶MiniMax")
    assert [f.key for f in fields][:4] == ["ratio", "time", "prompt", "image_0"]
    assert [f.type for f in fields][-3:] == ["audio", "audio", "audio"]
    src = {k: m.source for k, m in mapping.items()}
    assert src["ratio"] == "aspect" and src["time"] == "duration" and src["prompt"] == "prompt"
    assert src["image_0"] == "image" and src["audio_2"] == "audio"
    assert guess_step_kind(name, fields) == "video"


def test_capabilities():
    _, fields, mapping = setup()
    caps = capabilities_for(fields, mapping)
    assert caps.slots == {"reference": 6, "audio": 3}
    assert caps.requires == ["reference"]
    assert caps.durations == [3, 4, 5, 6, 8, 10, 12, 15]
    assert caps.aspects == ["16:9", "9:16", "1:1"]


def test_build_input_params():
    _, fields, mapping = setup()
    req = GenRequest(prompt="甲虫啃叶", duration=4.0, aspect="16:9")
    p = build_input_params(fields, mapping, req, {"image": ["https://x/a.png", "https://x/b.png"], "audio": []})
    assert p["ratio"] == "16:9" and p["time"] == 4 and p["prompt"] == "甲虫啃叶"
    assert p["image_0"] == "https://x/a.png" and p["image_1"] == "https://x/b.png" and p["image_2"] == ""
    assert p["audio_0"] == ""
    # 不支持的画幅退回默认值（label）
    p2 = build_input_params(fields, mapping, GenRequest(prompt="x", aspect="4:5"), {"image": ["u"]})
    assert p2["ratio"] == "9:16" and p2["time"] == 5


def test_required_image():
    _, fields, mapping = setup()
    with pytest.raises(ProviderError, match="参考图"):
        build_input_params(fields, mapping, GenRequest(prompt="x"), {"image": []})


def test_fixed_and_empty_mapping():
    _, fields, mapping = setup()
    mapping["ratio"] = FieldMapping(source="fixed", value="1:1 (Square)")
    mapping["audio_0"] = FieldMapping(source="empty")
    p = build_input_params(fields, mapping, GenRequest(prompt="x"), {"image": ["u"]})
    assert p["ratio"] == "1:1" and p["audio_0"] == ""


def test_responses():
    assert parse_task({"status": 0, "queueCount": 3}).message == "排队中，前面还有 3 个任务"
    assert parse_task({"status": 0, "queueCount": 0}).message == "排队中"
    assert parse_task({"status": 6}).state == State.running
    assert parse_task({"status": 2}).state == State.done
    assert parse_task({"status": 5}).state == State.failed
    assert extract_upload_url({"url": "https://f/x.png"}) == "https://f/x.png"
    assert extract_upload_url("https://f/y.png") == "https://f/y.png"
    files = extract_files({"files": [{"fileName": "out.mp4", "filePath": "/aigate.agidaas.file.prod/out.mp4", "fileType": "video"},
                                      {"downloadUrl": "https://cdn/x.mp4?sig=1"}]})
    assert files[0].url == "https://studio.aigate.cc/api/aigate.agidaas.file.prod/out.mp4"
    assert files[1].filename == "x.mp4"
    assert absolute("https://a/b") == "https://a/b"
