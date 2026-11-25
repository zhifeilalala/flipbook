"""视频缩略图：取 0.3 秒处的一帧，缩到 480 宽，存成 derived/<hash>/thumb.jpg。"""
from __future__ import annotations

import asyncio
import shutil
import subprocess
import tempfile
from pathlib import Path

from app.storage import Storage, derived_key


def thumb_key(sha256: str) -> str:
    return derived_key(sha256, "thumb.jpg")


async def ensure_video_thumb(storage: Storage, sha256: str, src: Path) -> str | None:
    """已有就直接返回 key；没有就用 ffmpeg 生成。没装 ffmpeg 或失败时返回 None。"""
    key = thumb_key(sha256)
    if await storage.exists(key):
        return key
    exe = shutil.which("ffmpeg")
    if exe is None or not Path(src).exists():
        return None
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "thumb.jpg"
        proc = await asyncio.to_thread(
            subprocess.run,
            [exe, "-y", "-loglevel", "error", "-ss", "0.3", "-i", str(src), "-frames:v", "1",
             "-vf", "scale=480:-2", "-q:v", "4", str(out)],
            capture_output=True,
        )
        if proc.returncode != 0 or not out.exists():
            # 太短的视频取 0.3 秒会失败，退回第一帧
            proc = await asyncio.to_thread(
                subprocess.run,
                [exe, "-y", "-loglevel", "error", "-i", str(src), "-frames:v", "1", "-vf", "scale=480:-2", str(out)],
                capture_output=True,
            )
            if proc.returncode != 0 or not out.exists():
                return None
        await storage.put_file(key, out, move=True)
    return key
