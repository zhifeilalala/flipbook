"""aigate 托管 ComfyUI 适配器（https://docs.aigate.cc/developer/comfyAPI）。

- 实例列表：GET  /api/openapi/comfyui/comfyuiInstance/list?appId=
- 提交：    POST /api/openapi/comfyui/comfyuiTask/create   {appId, instanceId, allowInput}
- 状态：    GET  /api/openapi/comfyui/comfyuiTask/status?taskId=
            0 排队 1 生成中 2 成功 3 取消 4 失败 5 超时
- 上传：    POST {comfyuiHost}/api/upload/image   multipart: image, type=input

注意：下载链接绑定实例，实例停止或释放后立刻失效，所以 worker 在成功后马上下载。
allowInput 用工作流 YAML 里 allow_input 指向的 JSON 模板，字符串里写 {{prompt}}、{{first_frame}} 等占位符。
"""
from __future__ import annotations

from typing import Any

from app.providers.base import (
    Capabilities,
    GenRequest,
    Health,
    JobStatus,
    ProviderError,
    RemoteFile,
    State,
)
from app.providers.workflow import WorkflowSpec, check_slots, fill_template, request_values
from app.net import net_client

API = "/api/openapi/comfyui"
STATUS_MAP = {0: State.queued, 1: State.running, 2: State.done, 3: State.canceled, 4: State.failed, 5: State.failed}


def _httpx():
    import httpx

    return httpx


class ComfyAigateProvider:
    def __init__(self, id: str, name: str = "", *, token: str, app_id: str, spec: WorkflowSpec,
                 base_url: str = "https://waas.aigate.cc", instance_id: str = "", timeout: float = 30.0,
                 **_: object):
        self.id = id
        self.name = name or "ComfyUI · aigate"
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.app_id = str(app_id)
        self.instance_id = str(instance_id or "")
        self.spec = spec
        self.timeout = timeout

    def capabilities(self) -> Capabilities:
        return self.spec.capabilities()

    @property
    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"}

    def _client(self, base: str | None = None):
        return net_client(base_url=base or self.base_url, timeout=self.timeout, headers=self._headers)

    async def _instance(self, c) -> dict[str, Any]:
        r = await c.get(f"{API}/comfyuiInstance/list", params={"appId": self.app_id})
        instances = unwrap(r) or []
        return pick_instance(instances, self.instance_id)

    async def health(self) -> Health:
        try:
            async with self._client() as c:
                inst = await self._instance(c)
            return Health(ok=True, message=f"实例 {inst.get('instanceId')} 运行中")
        except Exception as e:  # noqa: BLE001
            return Health(ok=False, message=str(e))

    async def submit(self, req: GenRequest) -> str:
        template = self.spec.load_allow_input()
        check_slots(self.spec, {k: len(v) for k, v in req.slots.items()})
        async with self._client() as c:
            inst = await self._instance(c)
            host = inst.get("comfyuiHost")
            values = request_values(self.spec, req)
            if req.slots:
                if not host:
                    raise ProviderError("实例没有 comfyuiHost，无法上传参考文件", retryable=False)
                async with self._client(host) as up:
                    for slot, inputs in req.slots.items():
                        values[slot] = [await self._upload(up, i.path, i.mime) for i in inputs]
            body = {
                "appId": self.app_id,
                "instanceId": inst.get("instanceId"),
                "allowInput": fill_template(template, values),
            }
            r = await c.post(f"{API}/comfyuiTask/create", json=body)
            return extract_task_id(unwrap(r))

    async def _upload(self, c, path, mime: str) -> str:
        with open(path, "rb") as f:
            r = await c.post("/api/upload/image", files={"image": (path.name, f, mime)}, data={"type": "input"})
        if r.status_code >= 400:
            raise ProviderError(f"上传到 aigate 实例失败：HTTP {r.status_code}", detail=r.text)
        data = r.json()
        sub = data.get("subfolder") or ""
        return f"{sub}/{data['name']}" if sub else data["name"]

    async def status(self, external_id: str) -> JobStatus:
        async with self._client() as c:
            r = await c.get(f"{API}/comfyuiTask/status", params={"taskId": external_id})
            return parse_status(unwrap(r))

    async def fetch(self, external_id: str) -> list[RemoteFile]:
        async with self._client() as c:
            r = await c.get(f"{API}/comfyuiTask/status", params={"taskId": external_id})
            data = unwrap(r) or {}
        files = data.get("files") or []
        if not files:
            raise ProviderError("任务成功但没有返回文件", retryable=False, detail=data)
        return [
            RemoteFile(url=f["downloadUrl"], filename=f.get("fileName") or f["downloadUrl"].rsplit("/", 1)[-1],
                       kind=f.get("fileType"))
            for f in files if f.get("downloadUrl")
        ]

    async def cancel(self, external_id: str) -> None:
        # 文档没有提供取消接口；本地标记为取消即可
        return None


# ---------- 纯解析函数 ----------

def unwrap(r) -> Any:
    """检查 aigate 的统一返回 {code, msg, errCode, data, ok}，返回 data。"""
    if r.status_code >= 500:
        raise ProviderError(f"aigate 服务端错误：HTTP {r.status_code}", retryable=True, detail=r.text)
    if r.status_code >= 400:
        raise ProviderError(f"aigate 请求被拒绝：HTTP {r.status_code}", retryable=False, detail=r.text)
    body = r.json()
    return unwrap_body(body)


def unwrap_body(body: Any) -> Any:
    if not isinstance(body, dict):
        return body
    ok = body.get("ok")
    code = body.get("code")
    if ok is False or (ok is None and code not in (None, 0, 200, "0", "200")):
        raise ProviderError(f"aigate 返回错误：{body.get('msg') or body.get('errCode') or code}",
                            retryable=False, detail=body)
    return body.get("data")


def pick_instance(instances: list[dict[str, Any]], wanted: str = "") -> dict[str, Any]:
    if wanted:
        for i in instances:
            if str(i.get("instanceId")) == wanted:
                if int(i.get("instanceStatus", -1)) != 2:
                    raise ProviderError(f"实例 {wanted} 没有在运行", retryable=True)
                return i
        raise ProviderError(f"找不到实例 {wanted}", retryable=False)
    for i in instances:
        if int(i.get("instanceStatus", -1)) == 2:
            return i
    raise ProviderError("没有运行中的 aigate 实例，请先在 aigate 后台启动", retryable=True)


def extract_task_id(data: Any) -> str:
    """文档没写清 create 返回的 data 里任务 id 的字段名，这里兼容几种写法。"""
    if isinstance(data, (str, int)):
        return str(data)
    if isinstance(data, dict):
        for key in ("taskId", "task_id", "id", "taskID"):
            if data.get(key):
                return str(data[key])
    raise ProviderError("aigate 没有返回任务 id", retryable=False, detail=data)


def parse_status(data: Any) -> JobStatus:
    data = data or {}
    code = int(data.get("status", 0))
    state = STATUS_MAP.get(code, State.running)
    msg = {5: "aigate 任务超时", 4: "aigate 任务失败"}.get(code)
    return JobStatus(state=state, progress=1.0 if state == State.done else None, message=msg)
