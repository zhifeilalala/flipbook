"""出站 HTTP 客户端。

httpx 每新建一个客户端都会重新加载一遍 CA 证书（这台机器上约 1.5 秒，而且是同步的，会把整个后端卡住）。
任务轮询每 3 秒每个任务都要建一个，任务一多后端就一直在卡。所以证书上下文只建一次，所有客户端共用。

另外：httpx 会自动读环境里的 *_PROXY，且解析 NO_PROXY 时不支持 IPv6 字面量 [::1]（会把它当端口报
InvalidPort）。本机挂了 Clash 之类的代理时这个坑必踩，所以在构造客户端前把畸形条目剔除掉。
"""
from __future__ import annotations

import os
import ssl
from functools import lru_cache

import httpx


@lru_cache(maxsize=1)
def ssl_context() -> ssl.SSLContext:
    import certifi

    return ssl.create_default_context(cafile=certifi.where())


def _sanitize_proxy_env() -> None:
    """去掉 NO_PROXY/no_proxy 里 httpx 解析不了的条目（带方括号或多余冒号的），避免建客户端直接抛错。"""
    for name in ("NO_PROXY", "no_proxy"):
        raw = os.environ.get(name)
        if not raw:
            continue
        kept = [h for h in (x.strip() for x in raw.split(",")) if h and "[" not in h and h.count(":") <= 1]
        if kept != [x.strip() for x in raw.split(",")]:
            os.environ[name] = ",".join(kept)


def net_client(**kw) -> httpx.AsyncClient:
    kw.setdefault("verify", ssl_context())
    _sanitize_proxy_env()
    return httpx.AsyncClient(**kw)
