"""用 ffprobe 读取尺寸和时长；没装 ffprobe 时返回空，不影响入库。"""
from __future__ import annotations

import asyncio
import json
import mimetypes
import shutil
import subprocess
from pathlib import Path

KIND_BY_PREFIX = {"image/": "image", "video/": "video", "audio/": "audio"}
EXTRA_TYPES = {".webp": "image/webp", ".mkv": "video/x-matroska", ".m4a": "audio/mp4", ".md": "text/markdown"}


def guess_mime(path: Path | str) -> str:
    ext = Path(path).suffix.lower()
    return EXTRA_TYPES.get(ext) or mimetypes.guess_type(str(path))[0] or "application/octet-stream"


def kind_of(mime: str) -> str:
    for prefix, kind in KIND_BY_PREFIX.items():
        if mime.startswith(prefix):
            return kind
    return "doc"


async def probe(path: Path) -> dict:
    exe = shutil.which("ffprobe")
    if exe is None:
        return {}
    proc = await asyncio.to_thread(
        subprocess.run,
        [exe, "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
        capture_output=True,
    )
    out = proc.stdout
    if proc.returncode != 0:
        return {}
    try:
        data = json.loads(out)
    except json.JSONDecodeError:
        return {}
    info: dict = {}
    for s in data.get("streams", []):
        if s.get("codec_type") == "video" and "width" in s:
            info["width"], info["height"] = int(s["width"]), int(s["height"])
            break
    dur = (data.get("format") or {}).get("duration")
    if dur:
        try:
            d = float(dur)
            # 单张图片 ffprobe 也会给一个极小的时长，忽略
            if d > 0.05:
                info["duration"] = round(d, 3)
        except ValueError:
            pass
    return info
