"""阿里云百炼（DashScope）生图适配器：千问图像 qwen-image 系列、Z-Image。

文档：https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference
      https://docs.bailian.console.aliyun.com/zh/model-studio/z-image-api-reference

- 同步：POST {base}/api/v1/services/aigc/multimodal-generation/generation
- 异步：POST {base}/api/v1/services/aigc/image-generation/generation  （头 X-DashScope-Async: enable）
        GET  {base}/api/v1/tasks/{task_id}   状态 PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED / UNKNOWN
- 请求体两种一样：model + input.messages[0].content = [{image}…, {text}] + parameters
- 结果在 output.choices[].message.content[].image，链接 24 小时有效（worker 完成后立刻下载入库）

qwen-image 走异步（后端重启也能接着查）；Z-Image 只有同步接口，submit 里直接等结果。
同一把百炼 API Key 以后也能给千问对话模型用，所以密钥类型叫 dashscope，不叫 qwen_image。
"""
from __future__ import annotations

import base64
import math
import uuid
from typing import Any

import httpx

from app.providers.base import (
    Capabilities, GenRequest, Health, JobStatus, ProviderError, RemoteFile, State,
)

DEFAULT_BASE = "https://dashscope.aliyuncs.com"
SYNC_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
ASYNC_PATH = "/api/v1/services/aigc/image-generation/generation"

ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"]
MAX_IMAGE_BYTES = 10 * 1024 * 1024

# 每个模型能做什么。界面「添加模型」的下拉框也用这张表；表里没有的型号按 qwen-image 默认值处理。
MODELS: dict[str, dict[str, Any]] = {
    "qwen-image-3.0-pro": {"label": "千问图像 3.0 Pro", "refs": 3, "negative": True, "async": True, "area": 1536 * 1536,
                           "note": "质量最好；可文生图，也可放 1～3 张图做编辑 / 参考"},
    "qwen-image-3.0": {"label": "千问图像 3.0", "refs": 3, "negative": True, "async": True, "area": 1328 * 1328,
                       "note": "质量和速度平衡；可放 1～3 张参考图"},
    "qwen-image-2.1-pro": {"label": "千问图像 2.1 Pro", "refs": 10, "negative": False, "async": True, "area": 1328 * 1328,
                           "note": "参考图最多 10 张，适合角色 + 场景 + 道具一起参考"},
    "qwen-image-2.1-turbo": {"label": "千问图像 2.1 Turbo", "refs": 10, "negative": False, "async": True, "area": 1328 * 1328,
                             "note": "性价比最高，参考图最多 10 张"},
    "z-image-turbo": {"label": "Z-Image Turbo", "refs": 0, "negative": False, "async": False, "area": 1536 * 864,
                      "note": "6B 小模型，几秒出图、0.1 元一张；只能文生图，不吃参考图"},
}
_FALLBACK = {"label": "", "refs": 3, "negative": False, "async": True, "area": 1328 * 1328, "note": ""}


def model_info(model: str) -> dict[str, Any]:
    return MODELS.get(model, {**_FALLBACK, "label": model})


def size_for(aspect: str | None, area: int) -> str | None:
    """画幅 → 「宽*高」：总像素接近 area，边长取 16 的倍数，并夹在 512² ~ 2048² 之间。"""
    if not aspect or ":" not in aspect:
        return None
    try:
        a, b = (float(x) for x in aspect.split(":", 1))
    except ValueError:
        return None
    if a <= 0 or b <= 0:
        return None
    area = max(512 * 512, min(2048 * 2048, area))
    w = math.sqrt(area * a / b)
    h = w * b / a
    r16 = lambda v: max(256, int(round(v / 16)) * 16)  # noqa: E731
    return f"{r16(w)}*{r16(h)}"


def _data_uri(path, mime: str) -> str:
    data = path.read_bytes()
    if len(data) > MAX_IMAGE_BYTES:
        raise ProviderError(f"参考图「{path.name}」超过 10 MB，百炼不收。先压缩一下再放进来。", retryable=False)
    return f"data:{mime or 'image/png'};base64,{base64.b64encode(data).decode('ascii')}"


def _images_in(output: dict[str, Any]) -> list[str]:
    urls: list[str] = []
    for ch in output.get("choices") or []:
        for c in ((ch.get("message") or {}).get("content") or []):
            if isinstance(c, dict) and c.get("image"):
                urls.append(c["image"])
    for r in output.get("results") or []:   # 老接口的写法，兼容一下
        if isinstance(r, dict) and r.get("url"):
            urls.append(r["url"])
    return urls


def _error(r: httpx.Response) -> ProviderError:
    try:
        body = r.json()
    except ValueError:
        body = {"message": r.text[:300]}
    code = body.get("code") or ""
    msg = body.get("message") or f"HTTP {r.status_code}"
    hint = {
        "InvalidApiKey": "百炼 API Key 不对或已作废，到「模型与密钥」里更换",
        "Arrearage": "百炼账户欠费，充值后再试",
        "DataInspectionFailed": "提示词或参考图没过内容审核，改一下再试",
        "IPInfringementSuspect": "疑似涉及版权形象，没过审核",
        "AccessDenied": "这把 Key 没有开通这个模型，到百炼控制台开通",
        "Model.AccessDenied": "这把 Key 没有开通这个模型，到百炼控制台开通",
    }.get(code)
    retry = r.status_code == 429 or r.status_code >= 500 or code.startswith("Throttling")
    return ProviderError(f"{hint or '百炼返回错误'}（{code or r.status_code}：{msg}）", retryable=retry, detail=body)


class BailianImageProvider:
    def __init__(self, id: str, name: str = "", *, token: str | None, model: str = "qwen-image-3.0",
                 base_url: str = DEFAULT_BASE, max_parallel: int = 2, prompt_extend: bool | None = None,
                 watermark: bool = False, **_: object):
        if not token:
            raise ValueError("缺少百炼 API Key")
        if not model:
            raise ValueError("缺少模型型号")
        self.id = id
        self.name = name or model
        self.token = token
        self.model = model.strip()
        self.base = (base_url or DEFAULT_BASE).rstrip("/")
        self.max_parallel = max(1, int(max_parallel or 1))
        self.info = model_info(self.model)
        # 千问默认开「智能改写提示词」；我们的提示词是按镜头写好的，默认关掉，免得被改走样
        self.prompt_extend = bool(prompt_extend) if prompt_extend is not None else False
        self.watermark = bool(watermark)
        self._sync_results: dict[str, list[str]] = {}

    # ---------- 能力 ----------

    def capabilities(self) -> Capabilities:
        refs = int(self.info["refs"])
        return Capabilities(step_kinds={"keyframe"}, slots={"reference": refs} if refs else {},
                            aspects=ASPECTS, max_parallel=self.max_parallel)

    def _headers(self, *, async_: bool = False) -> dict[str, str]:
        h = {"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"}
        if async_:
            h["X-DashScope-Async"] = "enable"
        return h

    async def health(self) -> Health:
        """用 OpenAI 兼容的模型列表接口验一下 Key，不生成、不花钱。"""
        try:
            async with httpx.AsyncClient(timeout=10) as c:
                r = await c.get(f"{self.base}/compatible-mode/v1/models", headers=self._headers())
        except httpx.HTTPError as e:
            return Health(ok=False, message=f"连不上百炼：{e}")
        if r.status_code in (401, 403):
            return Health(ok=False, message="百炼 API Key 不对或已作废")
        if r.status_code >= 500:
            return Health(ok=False, message=f"百炼服务异常（HTTP {r.status_code}）")
        return Health(ok=True, message=f"就绪 · {self.info['label'] or self.model}")

    # ---------- 提交 ----------

    def _body(self, req: GenRequest) -> dict[str, Any]:
        refs = [it for k in ("reference", "first_frame", "character", "location", "style") for it in req.slots.get(k, [])]
        if refs and not self.info["refs"]:
            raise ProviderError(f"{self.info['label'] or self.model} 只能文生图，不能放参考图", retryable=False)
        content: list[dict[str, Any]] = [{"image": _data_uri(it.path, it.mime)} for it in refs[: int(self.info["refs"]) or 0]]
        content.append({"text": req.prompt})
        params: dict[str, Any] = {"prompt_extend": self.prompt_extend}
        if self.info["async"]:      # Z-Image 没有这两个参数，传了会报错
            params["n"] = 1
            params["watermark"] = self.watermark
        size = req.extra.get("size") or size_for(req.aspect, int(self.info["area"]))
        if size:
            params["size"] = str(size).replace("x", "*")
        if req.seed is not None:
            params["seed"] = int(req.seed) % 2147483648
        if req.negative and self.info["negative"]:
            params["negative_prompt"] = req.negative
        return {"model": self.model, "input": {"messages": [{"role": "user", "content": content}]}, "parameters": params}

    async def submit(self, req: GenRequest) -> str:
        if not req.prompt.strip():
            raise ProviderError("提示词为空", retryable=False)
        body = self._body(req)
        if self.info["async"]:
            async with httpx.AsyncClient(timeout=60) as c:
                r = await c.post(self.base + ASYNC_PATH, json=body, headers=self._headers(async_=True))
            if r.status_code >= 400:
                raise _error(r)
            tid = ((r.json().get("output") or {}).get("task_id"))
            if not tid:
                raise ProviderError("百炼没有返回任务 ID", retryable=True, detail=r.json())
            return tid
        # 只有同步接口的模型：在这里等结果（一般几秒），结果先放内存，status / fetch 再取
        async with httpx.AsyncClient(timeout=httpx.Timeout(30, read=600)) as c:
            r = await c.post(self.base + SYNC_PATH, json=body, headers=self._headers())
        if r.status_code >= 400:
            raise _error(r)
        urls = _images_in(r.json().get("output") or {})
        if not urls:
            raise ProviderError("百炼没有返回图片", retryable=False, detail=r.json())
        key = f"sync:{uuid.uuid4().hex}"
        self._sync_results[key] = urls
        return key

    # ---------- 查询 / 取结果 ----------

    async def _task(self, task_id: str) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=30) as c:
            r = await c.get(f"{self.base}/api/v1/tasks/{task_id}", headers=self._headers())
        if r.status_code >= 400:
            raise _error(r)
        return r.json().get("output") or {}

    async def status(self, external_id: str) -> JobStatus:
        if external_id.startswith("sync:"):
            if external_id in self._sync_results:
                return JobStatus(state=State.done, progress=1.0)
            return JobStatus(state=State.failed, message="后端重启过，这张图的结果没保存下来，点重试再生成一次")
        out = await self._task(external_id)
        st = (out.get("task_status") or "").upper()
        if st in ("PENDING", ""):
            return JobStatus(state=State.queued, message="百炼排队中")
        if st == "RUNNING":
            return JobStatus(state=State.running)
        if st == "SUCCEEDED":
            return JobStatus(state=State.done, progress=1.0)
        if st == "CANCELED":
            return JobStatus(state=State.canceled)
        if st == "UNKNOWN":
            return JobStatus(state=State.failed, message="百炼查不到这个任务（任务只保留 24 小时）")
        return JobStatus(state=State.failed, message=f"百炼生成失败：{out.get('code') or ''} {out.get('message') or ''}".strip())

    async def fetch(self, external_id: str) -> list[RemoteFile]:
        if external_id.startswith("sync:"):
            urls = self._sync_results.get(external_id, [])
        else:
            urls = _images_in(await self._task(external_id))
        return [RemoteFile(url=u, filename=f"{i + 1}{_ext(u)}", kind="image") for i, u in enumerate(urls)]

    async def cancel(self, external_id: str) -> None:
        if external_id.startswith("sync:"):
            self._sync_results.pop(external_id, None)
            return
        # 只有排队中的任务能取消；取消不了也无所谓，本地会标记取消
        async with httpx.AsyncClient(timeout=15) as c:
            await c.post(f"{self.base}/api/v1/tasks/{external_id}/cancel", headers=self._headers())


def _ext(url: str) -> str:
    path = url.split("?", 1)[0].lower()
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        if path.endswith(ext):
            return ext
    return ".png"
