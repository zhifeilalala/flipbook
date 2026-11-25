"""自建 ComfyUI 适配器。

- 参考图：POST /upload/image
- 提交：  POST /prompt
- 状态：  GET /history/{id}，不在 history 里时看 GET /queue
- 结果：  GET /view?filename=&subfolder=&type=
第一版用轮询；实时进度（/ws）在路线第 2 步加。
"""
from __future__ import annotations

import uuid
from typing import Any
from urllib.parse import urlencode

from app.providers.base import (
    Capabilities,
    GenRequest,
    Health,
    JobStatus,
    ProviderError,
    RemoteFile,
    State,
)
from app.providers.workflow import WorkflowSpec, apply_to_graph, request_values
from app.net import net_client


def _httpx():
    import httpx  # 延迟导入，方便单独测试解析逻辑

    return httpx


class ComfyLocalProvider:
    def __init__(self, id: str, name: str = "", *, base_url: str = "http://127.0.0.1:8188",
                 spec: WorkflowSpec, timeout: float = 30.0, **_: object):
        self.id = id
        self.name = name or f"ComfyUI · {spec.id}"
        self.base_url = base_url.rstrip("/")
        self.spec = spec
        self.timeout = timeout
        self.client_id = uuid.uuid4().hex

    def capabilities(self) -> Capabilities:
        return self.spec.capabilities()

    def _client(self):
        return net_client(base_url=self.base_url, timeout=self.timeout)

    async def health(self) -> Health:
        try:
            async with self._client() as c:
                r = await c.get("/system_stats")
                r.raise_for_status()
                info = r.json()
            devices = info.get("devices") or []
            gpu = devices[0].get("name", "") if devices else ""
            return Health(ok=True, message=gpu or "在线")
        except Exception as e:  # noqa: BLE001
            return Health(ok=False, message=f"连不上 {self.base_url}：{e}")

    async def _upload(self, c, path, mime: str) -> str:
        with open(path, "rb") as f:
            files = {"image": (path.name, f, mime)}
            r = await c.post("/upload/image", files=files, data={"type": "input", "overwrite": "true"})
        if r.status_code >= 400:
            raise ProviderError(f"上传参考文件失败：HTTP {r.status_code}", detail=r.text)
        data = r.json()
        sub = data.get("subfolder") or ""
        return f"{sub}/{data['name']}" if sub else data["name"]

    async def submit(self, req: GenRequest) -> str:
        graph = self.spec.load_graph()
        async with self._client() as c:
            slot_files: dict[str, list[str]] = {}
            for slot, inputs in req.slots.items():
                slot_files[slot] = [await self._upload(c, i.path, i.mime) for i in inputs]
            prompt = apply_to_graph(self.spec, graph, request_values(self.spec, req), slot_files)
            r = await c.post("/prompt", json={"prompt": prompt, "client_id": self.client_id})
        if r.status_code >= 400:
            # ComfyUI 校验失败时返回 400 和 node_errors，这类错误重试也没用
            raise ProviderError("ComfyUI 拒绝了这个工作流", retryable=r.status_code >= 500, detail=_safe_json(r))
        data = r.json()
        if data.get("node_errors"):
            raise ProviderError("工作流节点报错", retryable=False, detail=data["node_errors"])
        return data["prompt_id"]

    async def status(self, external_id: str) -> JobStatus:
        async with self._client() as c:
            r = await c.get(f"/history/{external_id}")
            r.raise_for_status()
            history = r.json()
            if external_id in history:
                return parse_history_status(history[external_id])
            q = await c.get("/queue")
            q.raise_for_status()
            return parse_queue_status(q.json(), external_id)

    async def fetch(self, external_id: str) -> list[RemoteFile]:
        async with self._client() as c:
            r = await c.get(f"/history/{external_id}")
            r.raise_for_status()
            entry = r.json().get(external_id)
        if not entry:
            raise ProviderError("history 里找不到这个任务", retryable=True)
        return [
            RemoteFile(url=f"{self.base_url}/view?{urlencode(f)}", filename=f["filename"])
            for f in collect_outputs(entry, self.spec.output_nodes)
        ]

    async def cancel(self, external_id: str) -> None:
        async with self._client() as c:
            await c.post("/queue", json={"delete": [external_id]})
            q = await c.get("/queue")
            if parse_queue_status(q.json(), external_id).state == State.running:
                await c.post("/interrupt")


# ---------- 纯解析函数，便于测试 ----------

def parse_history_status(entry: dict[str, Any]) -> JobStatus:
    st = entry.get("status") or {}
    s = st.get("status_str")
    if s == "error":
        msg = _error_message(st.get("messages") or [])
        return JobStatus(state=State.failed, message=msg or "ComfyUI 执行出错")
    if st.get("completed") or s == "success":
        return JobStatus(state=State.done, progress=1.0)
    return JobStatus(state=State.running)


def parse_queue_status(queue: dict[str, Any], prompt_id: str) -> JobStatus:
    for item in queue.get("queue_running") or []:
        if len(item) > 1 and item[1] == prompt_id:
            return JobStatus(state=State.running)
    pending = queue.get("queue_pending") or []
    for pos, item in enumerate(pending):
        if len(item) > 1 and item[1] == prompt_id:
            return JobStatus(state=State.queued, message=f"排队第 {pos + 1} 位")
    # 既不在 history 也不在队列：大概率被删除或 ComfyUI 重启了
    return JobStatus(state=State.failed, message="ComfyUI 队列里找不到这个任务（可能已重启或被删除）")


def collect_outputs(entry: dict[str, Any], only_nodes: set[str] | None = None) -> list[dict[str, str]]:
    """从 history 的 outputs 里收集所有输出文件（images / gifs / videos / audio 等都收）。"""
    out: list[dict[str, str]] = []
    for node_id, node_out in (entry.get("outputs") or {}).items():
        if only_nodes and node_id not in only_nodes:
            continue
        for value in node_out.values():
            if not isinstance(value, list):
                continue
            for f in value:
                if isinstance(f, dict) and f.get("filename") and f.get("type", "output") == "output":
                    out.append({"filename": f["filename"], "subfolder": f.get("subfolder", ""), "type": "output"})
    return out


def _error_message(messages: list) -> str:
    for m in messages:
        if isinstance(m, list) and len(m) == 2 and m[0] == "execution_error":
            d = m[1] or {}
            return f"{d.get('node_type', '')}: {d.get('exception_message', '')}".strip(": ")
    return ""


def _safe_json(r) -> Any:
    try:
        return r.json()
    except Exception:  # noqa: BLE001
        return r.text
