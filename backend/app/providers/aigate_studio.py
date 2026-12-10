"""aigate 云扉工坊「工作流 API」适配器（按次计费，不用开实例）。

文档：https://docs.aigate.cc/developer/workflowAPI
- 参数定义：GET  https://studio.aigate.cc/api/comfyui/app/user/get?appId=   （公开，不用登录）
- 上传素材：POST .../comfyui_workflow/uploadFile?media_type=image|video|audio   multipart: file（保留 3 天）
- 创建任务：POST .../comfyui_workflow/create   {appId, inputParams}
- 查询任务：GET  .../comfyui_workflow/getTask?taskId=
  status：0 排队 1 生成中 2 成功 3 取消 4 失败 5 超时 6 上传结果中

文档没写清的几处（查询参数名、上传返回的地址字段、输出文件字段）都按常见写法做了兼容，
第一次真实调用后如有不对，改 _UPLOAD_URL_KEYS / _FILE_URL_KEYS / TASK_PARAM 即可。
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qs, urlparse

from pydantic import BaseModel, Field

from app.providers.base import (
    Capabilities, GenRequest, Health, JobStatus, ProviderError, RemoteFile, State,
)
from app.providers.comfy_aigate import extract_task_id, unwrap_body
from app.net import net_client

SITE = "https://studio.aigate.cc"
API = f"{SITE}/api"
OPEN = f"{API}/comfyui/open/v1/comfyui_workflow"
TASK_PARAM = "taskId"
STATUS_MAP = {0: State.queued, 1: State.running, 2: State.done, 3: State.canceled,
              4: State.failed, 5: State.failed, 6: State.running}

# 一个参数可以取值的来源；界面里的下拉框就是这些
SOURCES = {
    "prompt": "提示词",
    "negative": "反向提示词",
    "duration": "时长（秒）",
    "aspect": "画幅",
    "resolution": "分辨率",
    "seed": "Seed",
    "image": "参考图（按顺序：图1、图2…）",
    "first_frame": "首帧",
    "last_frame": "尾帧",
    "audio": "参考音频",
    "motion": "动作参考视频",
    "fixed": "固定值",
    "empty": "留空",
}


class EnumOption(BaseModel):
    label: str
    value: Any


class WorkflowField(BaseModel):
    key: str                      # fieldCode，也就是 inputParams 里的参数名
    node_key: str = ""            # 115.inputs.aspect_ratio
    label: str = ""
    type: str = "string"          # string / number / enum / image / audio / video
    optional: bool = False
    default: Any = None
    enums: list[EnumOption] = Field(default_factory=list)


class FieldMapping(BaseModel):
    source: str = "fixed"
    value: Any = None             # source=fixed 时用


# ---------------- 解析工作流参数定义 ----------------

def parse_app_id(text: str) -> str:
    """接受纯 ID，或工作流页面链接 …/workflow?workflowId=xxx。"""
    text = text.strip()
    if text.isdigit():
        return text
    q = parse_qs(urlparse(text).query)
    for k in ("workflowId", "appId", "id"):
        if q.get(k) and q[k][0].isdigit():
            return q[k][0]
    m = re.search(r"(\d{12,})", text)
    if m:
        return m.group(1)
    raise ValueError("没认出工作流 ID：请粘贴工作流页面的链接，或那串数字 ID")


def parse_app(data: dict[str, Any]) -> tuple[str, str, list[WorkflowField]]:
    """把 app/user/get 返回的 data 解析成（名称, 简介, 参数列表）。"""
    types: dict[str, dict] = data.get("allowInputType") or {}
    defaults: dict[str, Any] = data.get("allowInput") or {}
    aliases: dict[str, str] = data.get("allowInputAlias") or {}
    order = data.get("allowInputSort") or []

    def sort_key(node_key: str) -> tuple[int, str]:
        node = node_key.split(".", 1)[0]
        return (order.index(node) if node in order else len(order), node_key)

    fields: list[WorkflowField] = []
    for node_key in sorted(types or defaults, key=sort_key):
        t = types.get(node_key) or {}
        if t.get("editable") is False:
            continue
        vt = (t.get("valueType") or "string").lower()
        label = t.get("alias") or aliases.get(node_key) or node_key
        if vt == "file":   # 文件型再细分成音频 / 视频
            hint = f"{t.get('field', '')} {label} {t.get('fieldCode', '')}".lower()
            vt = "audio" if ("audio" in hint or "音频" in hint) else "video" if ("video" in hint or "视频" in hint) else "audio"
        fields.append(WorkflowField(
            key=t.get("fieldCode") or node_key,
            node_key=node_key,
            label=label,
            type=vt if vt in ("string", "number", "enum", "image", "audio", "video") else "string",
            optional=bool(t.get("optional", False)),
            default=t.get("value", defaults.get(node_key)),
            enums=[EnumOption(label=str(e.get("label", e.get("value"))), value=e.get("value")) for e in t.get("enums") or []],
        ))
    return data.get("appName") or "", data.get("intro") or "", fields


def auto_mapping(fields: list[WorkflowField]) -> dict[str, FieldMapping]:
    """按参数名和中文说明猜每个参数该接什么，界面里可以再改。"""
    out: dict[str, FieldMapping] = {}
    for f in fields:
        k, lab = f.key.lower(), f.label
        src = "fixed"
        if f.type == "string":
            if k in ("prompt", "text", "positive", "positive_prompt") or "提示词" in lab and not re.search("反向|负面", lab):
                src = "prompt"
            elif "negative" in k or re.search("反向|负面", lab):
                src = "negative"
        elif f.type == "number":
            if k in ("time", "duration", "seconds", "length", "video_length") or "时长" in lab:
                src = "duration"
            elif "seed" in k or "种子" in lab:
                src = "seed"
        elif f.type == "enum":
            if k in ("ratio", "aspect", "aspect_ratio") or "比例" in lab or "画幅" in lab:
                src = "aspect"
            elif k in ("pixel", "pixels", "megapixels", "resolution", "size") or "分辨率" in lab:
                src = "resolution"
        elif f.type == "image":
            src = "first_frame" if "首帧" in lab else "last_frame" if "尾帧" in lab else "image"
        elif f.type == "audio":
            src = "audio"
        elif f.type == "video":
            src = "motion"
        if src == "fixed" and _is_blank(f.default):
            # 没有默认值又必填的，不能留成固定空值——提交时必然报错。
            # 有枚举就取第一个当默认（作者推荐档），没枚举只能留空交给工作流兜。
            if f.enums:
                src = "first_enum"
            else:
                src = "empty"
        out[f.key] = FieldMapping(source=src, value=None if src != "fixed" else f.default)
    return out


def _is_blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def heal_mapping(fields: list[WorkflowField], mapping: dict[str, FieldMapping]) -> None:
    """就地修正历史脏配置：必填项被映射成 fixed/empty 但实际没有可用值时，回退到有值的来源。

    旧版本 auto_mapping 会把「枚举且默认值为空」的必填参数落成 fixed+空值，提交必报
    「…是必填的，但这次没有值」。数据库里已存的这种 settings 不会因代码更新而自愈，
    所以每次构建 provider 都先跑一遍这个修正。只动确实会失败的那几项，不碰用户手填的值。
    """
    for f in fields:
        m = mapping.get(f.key)
        if m is None or f.optional:
            continue
        if m.source == "fixed" and _is_blank(m.value) and _is_blank(f.default):
            if f.enums:                       # 有枚举就取第一个当固定值
                m.source = "first_enum"
                m.value = None
            elif f.type == "enum":
                m.source = "empty"
        elif m.source == "resolution" and _is_blank(m.value) and _is_blank(f.default) and not f.enums:
            m.source = "empty"


def guess_step_kind(name: str, fields: list[WorkflowField]) -> str:
    has_duration = any(f.type == "number" and ("时长" in f.label or f.key in ("time", "duration")) for f in fields)
    if not has_duration and "视频" not in name and re.search("图|image|img", name, re.I):
        return "keyframe"
    return "video"


def capabilities_for(fields: list[WorkflowField], mapping: dict[str, FieldMapping], *,
                     step_kind: str = "video", max_parallel: int = 2) -> Capabilities:
    by_src: dict[str, list[WorkflowField]] = {}
    for f in fields:
        by_src.setdefault(mapping.get(f.key, FieldMapping()).source, []).append(f)
    n_img = len(by_src.get("image", []))
    slots: dict[str, int] = {}
    if n_img:
        slots["reference"] = n_img
    for src in ("first_frame", "last_frame", "audio", "motion"):
        if by_src.get(src):
            slots[src] = len(by_src[src])

    durations: list[float] = []
    for f in by_src.get("duration", []):
        m = re.search(r"(\d+)\s*[-~～到]\s*(\d+)", f.label)
        lo, hi = (int(m.group(1)), int(m.group(2))) if m else (1, 15)
        durations = [d for d in (3, 4, 5, 6, 8, 10, 12, 15) if lo <= d <= hi]
    aspects = [e.label for f in by_src.get("aspect", []) for e in f.enums]
    requires = sorted({"reference" if src == "image" else src
                       for src in ("image", "first_frame", "last_frame") for f in by_src.get(src, []) if not f.optional})
    return Capabilities(step_kinds={step_kind}, slots=slots, durations=durations, aspects=aspects,
                        max_parallel=max_parallel, requires=requires)


def build_input_params(fields: list[WorkflowField], mapping: dict[str, FieldMapping], req: GenRequest,
                       files: dict[str, list[str]]) -> dict[str, Any]:
    """拼出 inputParams。files：槽位 → 已上传的地址（image 槽是角色 + 场景 + 风格合起来的顺序）。"""
    params: dict[str, Any] = {}
    counters: dict[str, int] = {}
    for f in fields:
        m = mapping.get(f.key, FieldMapping())
        src = m.source
        val: Any
        if src == "prompt":
            val = req.prompt
        elif src == "negative":
            val = req.negative or ""
        elif src == "duration":
            val = req.duration if req.duration is not None else f.default
            if val is not None and f.type == "number":
                val = int(round(float(val)))
        elif src == "aspect":
            val = _enum_label(f, req.aspect) or _enum_label(f, f.default) or _first_enum(f)
        elif src == "resolution":
            val = _enum_label(f, req.extra.get("resolution")) or _enum_label(f, m.value) \
                or _enum_label(f, f.default) or _first_enum(f)
        elif src == "first_enum":
            val = _first_enum(f)
        elif src == "seed":
            val = req.seed if req.seed is not None else f.default
        elif src in ("image", "first_frame", "last_frame", "audio", "motion"):
            i = counters.get(src, 0)
            counters[src] = i + 1
            pool = files.get(src, [])
            val = pool[i] if i < len(pool) else ""
        elif src == "empty":
            val = ""
        else:  # fixed
            val = m.value if m.value is not None else f.default
            if f.type == "enum":
                val = _enum_label(f, val) or val
        if (val is None or val == "") and not f.optional and src not in ("empty",):
            raise ProviderError(f"工作流参数「{f.label}」是必填的，但这次没有值"
                                + ("（请在镜头的参考图里至少放 1 张）" if src in ("image", "first_frame") else ""),
                                retryable=False)
        params[f.key] = "" if val is None else val
    return params


def _first_enum(f: WorkflowField) -> Any:
    return f.enums[0].label if f.enums else ""


def _enum_label(f: WorkflowField, v: Any) -> str | None:
    """网页表单和文档示例都传 label（如 9:16），这里统一换成 label。"""
    if v is None:
        return None
    for e in f.enums:
        if str(v) in (e.label, str(e.value)) or str(e.value).startswith(f"{v} "):
            return e.label
    return None


# ---------------- 解析返回 ----------------

_UPLOAD_URL_KEYS = ("url", "fileUrl", "downloadUrl", "filePath", "path", "fileName", "name")
_FILE_URL_KEYS = ("downloadUrl", "url", "fileUrl", "filePath", "path")


def absolute(u: str) -> str:
    if u.startswith(("http://", "https://")):
        return u
    return f"{API}{u}" if u.startswith("/") else f"{API}/{u}"


def extract_upload_url(data: Any) -> str:
    if isinstance(data, str) and data:
        return data
    if isinstance(data, dict):
        for k in _UPLOAD_URL_KEYS:
            if isinstance(data.get(k), str) and data[k]:
                return data[k]
    raise ProviderError("上传素材后没拿到文件地址", retryable=False, detail=data)


def parse_task(data: Any) -> JobStatus:
    data = data or {}
    code = int(data.get("status") or 0)
    state = STATUS_MAP.get(code, State.running)
    msg = None
    if code == 0:
        try:
            ahead = int(data.get("queueCount") or 0)
        except (TypeError, ValueError):
            ahead = 0
        msg = f"排队中，前面还有 {ahead} 个任务" if ahead > 0 else "排队中"
    elif code == 1:
        msg = "生成中"
    elif code == 6:
        msg = "正在上传结果"
    elif code in (4, 5):
        msg = data.get("errorMsg") or data.get("message") or ("aigate 任务超时" if code == 5 else "aigate 任务失败")
    return JobStatus(state=state, progress=1.0 if state == State.done else None, message=msg)


def extract_files(data: Any) -> list[RemoteFile]:
    out: list[RemoteFile] = []
    for f in (data or {}).get("files") or []:
        if isinstance(f, str):
            out.append(RemoteFile(url=absolute(f), filename=f.rsplit("/", 1)[-1]))
            continue
        url = next((f[k] for k in _FILE_URL_KEYS if isinstance(f.get(k), str) and f[k]), None)
        if url:
            out.append(RemoteFile(url=absolute(url), filename=f.get("fileName") or url.rsplit("/", 1)[-1].split("?")[0],
                                  kind=f.get("fileType")))
    return out


# ---------------- 适配器 ----------------

def _httpx():
    import httpx

    return httpx


async def fetch_app(app_id: str, timeout: float = 20.0) -> dict[str, Any]:
    async with net_client(timeout=timeout) as c:
        r = await c.get(f"{API}/comfyui/app/user/get", params={"appId": app_id})
    if r.status_code >= 400:
        raise ProviderError(f"读取工作流失败：HTTP {r.status_code}", retryable=r.status_code >= 500)
    data = unwrap_body(r.json())
    if not data:
        raise ProviderError("没有这个工作流，检查一下 ID", retryable=False)
    return data


class AigateStudioProvider:
    def __init__(self, id: str, name: str = "", *, token: str | None, app_id: str,
                 fields: list[dict], mapping: dict[str, dict], step_kind: str = "video",
                 max_parallel: int = 2, timeout: float = 60.0, **_: object):
        self.id = id
        self.name = name or "aigate 工作流"
        self.token = token
        self.app_id = str(app_id)
        self.fields = [WorkflowField.model_validate(f) for f in fields]
        self.mapping = {k: FieldMapping.model_validate(v) for k, v in mapping.items()}
        heal_mapping(self.fields, self.mapping)   # 修历史脏配置（如 pixel=fixed+空值）
        self.step_kind = step_kind
        self.max_parallel = int(max_parallel)
        self.timeout = timeout

    def capabilities(self) -> Capabilities:
        return capabilities_for(self.fields, self.mapping, step_kind=self.step_kind, max_parallel=self.max_parallel)

    def _client(self):
        if not self.token:
            raise ProviderError("这个模型还没选密钥", retryable=False)
        return net_client(timeout=self.timeout, headers={"Authorization": f"Bearer {self.token}"})

    async def health(self) -> Health:
        if not self.token:
            return Health(ok=False, message="还没选密钥")
        try:
            await fetch_app(self.app_id, timeout=8)
        except Exception as e:  # noqa: BLE001
            return Health(ok=False, message=str(e))
        return Health(ok=True, message="云端工作流 · 按次计费")

    async def _upload(self, c, path, mime: str) -> str:
        media = "image" if mime.startswith("image/") else "audio" if mime.startswith("audio/") else "video"
        with open(path, "rb") as fh:
            r = await c.post(f"{OPEN}/uploadFile", params={"media_type": media}, files={"file": (path.name, fh, mime)})
        if r.status_code >= 400:
            raise ProviderError(f"上传素材失败：HTTP {r.status_code}", retryable=r.status_code >= 500, detail=r.text)
        return extract_upload_url(unwrap_body(r.json()))

    async def submit(self, req: GenRequest) -> str:
        n_img = sum(1 for f in self.fields if self.mapping.get(f.key, FieldMapping()).source == "image")
        pool = [*req.slots.get("reference", []), *req.slots.get("character", []),
                *req.slots.get("location", []), *req.slots.get("style", [])]
        if len(pool) > n_img:
            raise ProviderError(f"这个工作流最多 {n_img} 张参考图，这次有 {len(pool)} 张", retryable=False)
        async with self._client() as c:
            files: dict[str, list[str]] = {"image": [await self._upload(c, i.path, i.mime) for i in pool]}
            for slot in ("first_frame", "last_frame", "audio", "motion"):
                files[slot] = [await self._upload(c, i.path, i.mime) for i in req.slots.get(slot, [])]
            params = build_input_params(self.fields, self.mapping, req, files)
            r = await c.post(f"{OPEN}/create", json={"appId": self.app_id, "inputParams": params})
        if r.status_code >= 400:
            raise ProviderError(f"创建任务失败：HTTP {r.status_code}", retryable=r.status_code >= 500, detail=r.text)
        return extract_task_id(unwrap_body(r.json()))

    async def _task(self, external_id: str) -> Any:
        async with self._client() as c:
            r = await c.get(f"{OPEN}/getTask", params={TASK_PARAM: external_id})
        if r.status_code >= 400:
            raise ProviderError(f"查询任务失败：HTTP {r.status_code}", retryable=r.status_code >= 500, detail=r.text)
        return unwrap_body(r.json())

    async def status(self, external_id: str) -> JobStatus:
        return parse_task(await self._task(external_id))

    async def fetch(self, external_id: str) -> list[RemoteFile]:
        data = await self._task(external_id)
        files = extract_files(data)
        if not files:
            raise ProviderError("任务成功但没有返回文件", retryable=False, detail=data)
        return files

    async def cancel(self, external_id: str) -> None:
        return None   # 文档说明排队中的任务不能取消；本地标记为取消即可
