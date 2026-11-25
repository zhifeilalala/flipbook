"""出站 HTTP 客户端。

httpx 每新建一个客户端都会重新加载一遍 CA 证书（这台机器上约 1.5 秒，而且是同步的，会把整个后端卡住）。
任务轮询每 3 秒每个任务都要建一个，任务一多后端就一直在卡。所以证书上下文只建一次，所有客户端共用。
"""
from __future__ import annotations

import ssl
from functools import lru_cache

import httpx


@lru_cache(maxsize=1)
def ssl_context() -> ssl.SSLContext:
    import certifi

    return ssl.create_default_context(cafile=certifi.where())


def net_client(**kw) -> httpx.AsyncClient:
    kw.setdefault("verify", ssl_context())
    return httpx.AsyncClient(**kw)
