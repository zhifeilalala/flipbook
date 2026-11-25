import json

import pytest

from app.providers.base import GenRequest
from app.providers.workflow import (
    WorkflowError, WorkflowSpec, apply_to_graph, apply_transform, check_slots, fill_template, load_workflow,
    request_values,
)

GRAPH = {
    "3": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 20}},
    "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "old"}},
    "12": {"class_type": "LoadImage", "inputs": {"image": "x.png"}},
    "20": {"class_type": "EmptyLatentVideo", "inputs": {"length": 49, "width": 512, "height": 512}},
    "31": {"class_type": "LoadImage", "inputs": {"image": "a.png"}},
    "32": {"class_type": "LoadImage", "inputs": {"image": "b.png"}},
}


def spec() -> WorkflowSpec:
    return WorkflowSpec.model_validate({
        "id": "t",
        "slots": {"first_frame": {"node": "12", "input": "image"},
                  "character": {"nodes": ["31", "32"], "input": "image"}},
        "params": {"prompt": {"node": "6", "input": "text"},
                   "seed": {"node": "3", "input": "seed"},
                   "duration": {"node": "20", "input": "length", "transform": "sec*24+1"},
                   "width": {"node": "20", "input": "width"},
                   "height": {"node": "20", "input": "height"}},
        "aspect_sizes": {"16:9": [1280, 720]},
    })


def test_apply_params_and_slots():
    sp = spec()
    req = GenRequest(prompt="beetle", seed=42, duration=4, aspect="16:9")
    g = apply_to_graph(sp, GRAPH, request_values(sp, req), {"first_frame": ["k2.png"], "character": ["c1.png", "c2.png"]})
    assert g["6"]["inputs"]["text"] == "beetle"
    assert g["3"]["inputs"]["seed"] == 42
    assert g["20"]["inputs"] == {"length": 97, "width": 1280, "height": 720}
    assert g["12"]["inputs"]["image"] == "k2.png"
    assert g["31"]["inputs"]["image"] == "c1.png" and g["32"]["inputs"]["image"] == "c2.png"
    # 原图不被修改，未传的参数保留原值
    assert GRAPH["6"]["inputs"]["text"] == "old"
    assert g["3"]["inputs"]["steps"] == 20


def test_unset_params_keep_original():
    sp = spec()
    g = apply_to_graph(sp, GRAPH, request_values(sp, GenRequest(prompt="p")), {})
    assert g["3"]["inputs"]["seed"] == 1
    assert g["20"]["inputs"]["length"] == 49


def test_slot_limits():
    sp = spec()
    with pytest.raises(WorkflowError):
        check_slots(sp, {"character": 3})
    with pytest.raises(WorkflowError):
        check_slots(sp, {"last_frame": 1})
    check_slots(sp, {"last_frame": 0, "character": 2})


def test_capabilities():
    caps = spec().capabilities()
    assert caps.slots == {"first_frame": 1, "character": 2}
    assert caps.aspects == ["16:9"]


def test_transforms():
    assert apply_transform(4, "sec*24") == 96
    assert apply_transform(4.5, "sec * 24 + 1") == 109
    assert apply_transform("7", "int") == 7
    with pytest.raises(WorkflowError):
        apply_transform(1, "eval(1)")


def test_fill_template():
    tpl = {"seed": "{{seed}}", "text": "主题：{{prompt}}", "imgs": ["{{character}}", "{{character.1}}", "{{character.5}}"],
           "nested": [{"v": "{{missing}}"}], "keep": 3}
    out = fill_template(tpl, {"seed": 7, "prompt": "甲虫", "character": ["a.png", "b.png"]})
    assert out == {"seed": 7, "text": "主题：甲虫", "imgs": ["a.png", "b.png", None], "nested": [{"v": None}], "keep": 3}


def test_load_workflow(tmp_path):
    (tmp_path / "w.yaml").write_text("workflow: w.json\nparams:\n  prompt: {node: '6', input: text}\n", encoding="utf-8")
    (tmp_path / "w.json").write_text(json.dumps(GRAPH), encoding="utf-8")
    sp = load_workflow(tmp_path, "w")
    assert sp.id == "w"
    assert sp.load_graph()["6"]["inputs"]["text"] == "old"
    with pytest.raises(WorkflowError):
        load_workflow(tmp_path, "nope")


def test_example_workflows_parse():
    from pathlib import Path

    d = Path(__file__).resolve().parent.parent / "workflows"
    assert load_workflow(d, "minimax_i2v").capabilities().slots == {"first_frame": 1}
    a = load_workflow(d, "aigate_i2v")
    assert a.capabilities().slots == {"first_frame": 1, "last_frame": 1}
    assert "{{prompt}}" in json.dumps(a.load_allow_input())
