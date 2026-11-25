"""ComfyUI 工作流的「模板 + 映射」。

一个 YAML 描述一个可选的模型：
- workflow：在 ComfyUI 里「导出 (API)」得到的 JSON（comfy_local 用）
- allow_input：aigate 导出的 allowInput 模板（comfy_aigate 用，字符串里写 {{prompt}} 这样的占位符）
- slots / params：统一请求里的字段写到哪个节点的哪个输入
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field

from app.providers.base import Capabilities, GenRequest


class NodeTarget(BaseModel):
    node: str | None = None
    nodes: list[str] = Field(default_factory=list)   # 多个输入时依次写入这些节点
    input: str
    max: int = 1
    transform: str | None = None
    default: Any = None

    def node_for(self, index: int) -> str:
        if self.nodes:
            if index >= len(self.nodes):
                raise WorkflowError(f"槽位最多 {len(self.nodes)} 个输入")
            return self.nodes[index]
        if self.node is None:
            raise WorkflowError("映射缺少 node 或 nodes")
        if index > 0:
            raise WorkflowError("这个槽位只映射了一个节点，不能放多个输入")
        return self.node

    @property
    def capacity(self) -> int:
        return len(self.nodes) if self.nodes else self.max


class OutputTarget(BaseModel):
    node: str


class WorkflowSpec(BaseModel):
    id: str
    version: int = 1
    step_kind: str = "video"
    workflow: str | None = None
    allow_input: str | None = None
    slots: dict[str, NodeTarget] = Field(default_factory=dict)
    params: dict[str, NodeTarget] = Field(default_factory=dict)
    outputs: dict[str, OutputTarget] = Field(default_factory=dict)
    durations: list[float] = Field(default_factory=list)
    aspects: list[str] = Field(default_factory=list)
    # 画幅 → [宽, 高]；params 里写 width / height 时从这里取
    aspect_sizes: dict[str, list[int]] = Field(default_factory=dict)
    max_parallel: int = 1

    base_dir: Path = Path(".")

    def capabilities(self) -> Capabilities:
        return Capabilities(
            step_kinds={self.step_kind},
            slots={k: v.capacity for k, v in self.slots.items()},
            durations=self.durations,
            aspects=self.aspects or list(self.aspect_sizes.keys()),
            max_parallel=self.max_parallel,
        )

    def load_graph(self) -> dict[str, Any]:
        if not self.workflow:
            raise WorkflowError(f"{self.id}.yaml 没有写 workflow")
        return json.loads((self.base_dir / self.workflow).read_text(encoding="utf-8"))

    def load_allow_input(self) -> Any:
        if not self.allow_input:
            raise WorkflowError(f"{self.id}.yaml 没有写 allow_input")
        return json.loads((self.base_dir / self.allow_input).read_text(encoding="utf-8"))

    @property
    def output_nodes(self) -> set[str]:
        return {o.node for o in self.outputs.values()}


class WorkflowError(Exception):
    pass


def load_workflow(workflows_dir: Path, workflow_id: str) -> WorkflowSpec:
    path = workflows_dir / f"{workflow_id}.yaml"
    if not path.exists():
        raise WorkflowError(f"找不到工作流映射：{path}")
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    data.setdefault("id", workflow_id)
    spec = WorkflowSpec.model_validate(data)
    spec.base_dir = workflows_dir
    return spec


_SEC = re.compile(r"^sec\*(\d+(?:\.\d+)?)(?:\+(\d+))?$")


def apply_transform(value: Any, transform: str | None) -> Any:
    """支持：int、float、str、sec*24、sec*24+1（秒 → 帧数）。"""
    if transform is None or value is None:
        return value
    t = transform.replace(" ", "")
    if t == "int":
        return int(value)
    if t == "float":
        return float(value)
    if t == "str":
        return str(value)
    m = _SEC.match(t)
    if m:
        frames = round(float(value) * float(m.group(1)))
        return frames + int(m.group(2) or 0)
    raise WorkflowError(f"不认识的 transform：{transform}")


def request_values(spec: WorkflowSpec, req: GenRequest) -> dict[str, Any]:
    """把统一请求展开成「参数名 → 值」。"""
    values: dict[str, Any] = {
        "prompt": req.prompt,
        "negative": req.negative or "",
        "seed": req.seed,
        "duration": req.duration,
        "aspect": req.aspect,
    }
    if req.aspect and req.aspect in spec.aspect_sizes:
        w, h = spec.aspect_sizes[req.aspect]
        values["width"], values["height"] = w, h
    values.update(req.extra)
    return values


def check_slots(spec: WorkflowSpec, slot_counts: dict[str, int]) -> None:
    for slot, n in slot_counts.items():
        if n == 0:
            continue
        if slot not in spec.slots:
            raise WorkflowError(f"工作流 {spec.id} 不支持槽位「{slot}」")
        cap = spec.slots[slot].capacity
        if n > cap:
            raise WorkflowError(f"槽位「{slot}」最多 {cap} 个，收到 {n} 个")


def apply_to_graph(
    spec: WorkflowSpec,
    graph: dict[str, Any],
    values: dict[str, Any],
    slot_files: dict[str, list[str]],
) -> dict[str, Any]:
    """把参数和槽位文件名写进 ComfyUI API 格式的工作流，返回新的 dict。"""
    g = copy.deepcopy(graph)

    def put(node_id: str, key: str, value: Any) -> None:
        node = g.get(node_id)
        if node is None:
            raise WorkflowError(f"工作流里没有节点 {node_id}")
        node.setdefault("inputs", {})[key] = value

    for name, target in spec.params.items():
        value = values.get(name)
        if value is None:
            value = target.default
        if value is None:
            continue  # 不填就保留工作流里原来的值
        put(target.node_for(0), target.input, apply_transform(value, target.transform))

    check_slots(spec, {k: len(v) for k, v in slot_files.items()})
    for slot, files in slot_files.items():
        target = spec.slots[slot] if files else None
        for i, filename in enumerate(files):
            put(target.node_for(i), target.input, filename)
    return g


_PLACEHOLDER = re.compile(r"\{\{\s*([\w.]+)\s*\}\}")


def fill_template(template: Any, values: dict[str, Any]) -> Any:
    """递归替换 {{name}} 占位符。

    - 整个字符串就是一个占位符时，替换成原类型的值（数字还是数字）。
    - 字符串里夹着占位符时，按字符串拼接。
    - 槽位用 {{first_frame}}、{{character.1}}（第二个）这样的写法。
    - 值为 None 的占位符：整串占位符保持 None，夹在字符串里替换为空。
    """
    if isinstance(template, dict):
        return {k: fill_template(v, values) for k, v in template.items()}
    if isinstance(template, list):
        return [fill_template(v, values) for v in template]
    if isinstance(template, str):
        whole = _PLACEHOLDER.fullmatch(template.strip())
        if whole:
            return _lookup(values, whole.group(1))
        return _PLACEHOLDER.sub(lambda m: "" if (v := _lookup(values, m.group(1))) is None else str(v), template)
    return template


def _lookup(values: dict[str, Any], dotted: str) -> Any:
    name, _, idx = dotted.partition(".")
    v = values.get(name)
    if isinstance(v, list):
        i = int(idx) if idx else 0
        return v[i] if i < len(v) else None
    return v
