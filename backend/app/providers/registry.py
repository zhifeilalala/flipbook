"""模型连接注册表。

模型配置和密钥存在数据库里（界面「模型与密钥」管理）。第一次启动、数据库里还没有模型时，
会把 config.toml 里的 [[providers]] 导入一次，之后以数据库为准。

新增一种适配器：写好适配器类，在 ADAPTERS 里加一行，在 CATALOG 里写上界面要的说明。
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Callable

from app.config import Settings
from app.providers.aigate_studio import AigateStudioProvider
from app.providers.bailian_image import BailianImageProvider
from app.providers.base import Provider
from app.providers.comfy_aigate import ComfyAigateProvider
from app.providers.comfy_local import ComfyLocalProvider
from app.providers.mock import MockProvider
from app.providers.workflow import load_workflow

log = logging.getLogger(__name__)

Factory = Callable[[str, str, dict[str, Any], "str | None", Settings], Provider]


def _workflow(opts: dict, settings: Settings):
    name = opts.pop("workflow", None)
    if not name:
        raise ValueError("缺少 workflow（对应 workflows/<名字>.yaml）")
    return load_workflow(settings.workflows_dir, name)


def _mock(pid, name, opts, secret, settings):
    return MockProvider(pid, name, **{"work_dir": settings.resolve("./data/tmp"), **opts})


def _comfy_local(pid, name, opts, secret, settings):
    return ComfyLocalProvider(pid, name, spec=_workflow(opts, settings), **opts)


def _comfy_aigate(pid, name, opts, secret, settings):
    return ComfyAigateProvider(pid, name, spec=_workflow(opts, settings), token=secret or "", **opts)


def _aigate_studio(pid, name, opts, secret, settings):
    # token 只走密钥表；config.toml 里写的那份由 seed_from_config 弹出后建 Credential
    opts.pop("token", None)
    return AigateStudioProvider(pid, name, token=secret, **opts)


def _bailian_image(pid, name, opts, secret, settings):
    return BailianImageProvider(pid, name, token=secret, **opts)


ADAPTERS: dict[str, Factory] = {
    "bailian_image": _bailian_image,
    "aigate_studio": _aigate_studio,
    "comfy_local": _comfy_local,
    "comfy_aigate": _comfy_aigate,
    "mock": _mock,
}

# 界面「添加模型」用的说明。
# credential：需要哪类密钥（None = 不需要）。一个平台一类密钥，同一把可以给这个平台的多个模型用。
# outputs：这种接入能出什么（video / image；以后的对话模型是 chat），界面按它分组。
#   真正的能力以模型实例的 capabilities().step_kinds 为准（aigate 工作流两种都可能）。
CATALOG: list[dict[str, Any]] = [
    {"adapter": "bailian_image", "label": "阿里云百炼 · 生图", "credential": "dashscope", "outputs": ["image"],
     "description": "千问图像 qwen-image、Z-Image 等。按张计费，填百炼 API Key、选型号就能用。"},
    {"adapter": "aigate_studio", "label": "aigate 云扉工作流", "credential": "aigate", "outputs": ["video", "image"],
     "description": "云扉工坊上的现成工作流，按次计费，不用开机器。粘贴工作流链接，自动读取参数。"},
    {"adapter": "comfy_local", "label": "自己的 ComfyUI", "credential": None, "outputs": ["video", "image"],
     "description": "本机或局域网里的 ComfyUI。需要一份「导出 (API)」的工作流和对应的映射 YAML。"},
    {"adapter": "comfy_aigate", "label": "aigate 托管实例", "credential": "aigate", "outputs": ["video", "image"],
     "description": "在 aigate 上自己开的 ComfyUI 实例（按时长计费）。需要 appId 和映射 YAML。"},
    {"adapter": "mock", "label": "Mock 测试", "credential": None, "outputs": ["video", "image"],
     "description": "几秒后返回一段测试视频或测试图，不花钱，用来试界面和队列。"},
]
CREDENTIAL_KINDS = {"aigate": "aigate API Token", "dashscope": "阿里云百炼 API Key"}
# 新建密钥时的提示：去哪里拿
CREDENTIAL_HELP = {
    "aigate": "在 studio.aigate.cc/dashboard/token 创建的 API Token",
    "dashscope": "百炼控制台 → API-KEY 里创建的 sk-…（北京地域）",
}


@dataclass
class ProviderEntry:
    id: str
    name: str
    adapter: str
    enabled: bool
    error: str | None = None
    provider: Provider | None = None
    extra: dict[str, Any] = field(default_factory=dict)


class ProviderRegistry:
    """运行中的模型实例。界面改了配置后调用 reload()，worker 下一轮就用新的。"""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.providers: dict[str, Provider] = {}
        self.errors: dict[str, str] = {}
        self.entries: dict[str, ProviderEntry] = {}

    def build(self, rows: list[tuple[Any, str | None]]) -> None:
        """rows：(ProviderConfig, 解密后的密钥或 None)。"""
        providers, errors, entries = {}, {}, {}
        for cfg, secret in rows:
            entry = ProviderEntry(cfg.id, cfg.name, cfg.adapter, cfg.enabled)
            entries[cfg.id] = entry
            if not cfg.enabled:
                continue
            factory = ADAPTERS.get(cfg.adapter)
            try:
                if factory is None:
                    raise ValueError(f"未知的适配器：{cfg.adapter}")
                entry.provider = factory(cfg.id, cfg.name, dict(cfg.settings or {}), secret, self.settings)
                providers[cfg.id] = entry.provider
            except Exception as e:  # noqa: BLE001 —— 一个模型配错不影响其他模型
                log.warning("模型 %s 加载失败：%s", cfg.id, e)
                entry.error = str(e)
                errors[cfg.id] = str(e)
        self.providers, self.errors, self.entries = providers, errors, entries

    async def reload(self, sessionmaker) -> None:
        from sqlalchemy import select

        from app.db.models import Credential, ProviderConfig
        from app.keystore import box_for

        box = box_for(str(self.settings.resolve("./data/secret.key")))
        async with sessionmaker() as s:
            cfgs = (await s.execute(select(ProviderConfig).order_by(ProviderConfig.order, ProviderConfig.created_at))).scalars().all()
            creds = {c.id: c for c in (await s.execute(select(Credential))).scalars().all()}
        rows = []
        for cfg in cfgs:
            cred = creds.get(cfg.credential_id) if cfg.credential_id else None
            rows.append((cfg, box.decrypt(cred.secret_enc) if cred else None))
        self.build(rows)

    def get(self, provider_id: str) -> Provider:
        if provider_id not in self.providers:
            entry = self.entries.get(provider_id)
            reason = (entry.error or ("已停用" if not entry.enabled else "")) if entry else "已删除或不存在"
            raise KeyError(f"模型 {provider_id} 不可用：{reason}")
        return self.providers[provider_id]

    def __iter__(self):
        return iter(self.providers.values())


async def seed_from_config(sessionmaker, settings: Settings) -> int:
    """数据库里还没有模型时，把 config.toml 的 [[providers]] 导进来（只做一次）。"""
    from sqlalchemy import func, select

    from app.db.models import Credential, ProviderConfig
    from app.keystore import box_for, hint

    box = box_for(str(settings.resolve("./data/secret.key")))
    async with sessionmaker() as s:
        if (await s.execute(select(func.count()).select_from(ProviderConfig))).scalar():
            return 0
        n = 0
        for i, p in enumerate(settings.providers):
            opts = p.settings()
            token = opts.pop("token", None)
            cred_id = None
            if token and "填" not in token:
                cred = Credential(kind="aigate", name=f"{p.name or p.id} 的 Token",
                                  secret_enc=box.encrypt(token), hint=hint(token))
                s.add(cred)
                await s.flush()
                cred_id = cred.id
            s.add(ProviderConfig(id=p.id, adapter=p.adapter, name=p.name or p.id, enabled=p.enabled,
                                 credential_id=cred_id, settings=opts, order=i))
            n += 1
        await s.commit()
        return n
