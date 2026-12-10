"""从线上工作流定义生成 config.toml 里的 [[providers]] 片段（内联表必须单行）。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.providers.aigate_studio import auto_mapping, parse_app  # noqa: E402


def inline(d: dict) -> str:
    """TOML 内联表：裸 key，值用 JSON 字面量（JSON 对象要递归转）。"""
    parts = []
    for k, v in d.items():
        if isinstance(v, dict):
            lit = inline(v)
        elif isinstance(v, list):
            lit = "[" + ", ".join(inline(x) if isinstance(x, dict) else json.dumps(x, ensure_ascii=False) for x in v) + "]"
        else:
            lit = json.dumps(v, ensure_ascii=False)
        parts.append(f"{k} = {lit}")
    return "{" + ", ".join(parts) + "}"


def snippet(app_json: Path, pid: str, name: str, token: str = "在这里填 aigate 的 API Token") -> str:
    _, _, fields = parse_app(json.loads(app_json.read_text(encoding="utf-8")))
    mapping = auto_mapping(fields)
    lines = [
        "[[providers]]",
        f"id = {json.dumps(pid)}",
        'adapter = "aigate_studio"',
        f"name = {json.dumps(name, ensure_ascii=False)}",
        "enabled = false",
        f"token = {json.dumps(token, ensure_ascii=False)}",
        f"app_id = {json.dumps(str(app_json.stem.split('_')[-1]))}",
        'step_kind = "video"',
        "max_parallel = 2",
        "fields = [\n  " + ",\n  ".join(inline(f.model_dump(exclude_none=True)) for f in fields) + "\n]",
        "mapping = { " + ", ".join(f"{k} = {inline(m.model_dump(exclude_none=True))}" for k, m in mapping.items()) + " }",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    print(snippet(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("tests/fixtures/aigate_app_1163419764916224000.json"),
                  "aigate_h3_flf2v", "MiniMax H3 · 首尾帧生视频"))
