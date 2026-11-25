"""从视频里截一帧，存成 PNG（原分辨率、无损），用来当下一段的首帧 / 参考图。"""
from __future__ import annotations

import asyncio
import shutil
import subprocess
from pathlib import Path


class FrameError(Exception):
    pass


def _run(args: list[str]) -> bool:
    return subprocess.run(args, capture_output=True).returncode == 0


async def extract_frame(src: Path, out: Path, *, time: float | None = None, last: bool = False) -> None:
    """time 秒处的那一帧；last=True 取最后一帧。time 超过结尾时也退回最后一帧。"""
    exe = shutil.which("ffmpeg")
    if exe is None:
        raise FrameError("截帧需要 ffmpeg，请先安装")
    if not Path(src).exists():
        raise FrameError("找不到视频文件")
    base = [exe, "-y", "-loglevel", "error"]
    if not last:
        t = max(0.0, float(time or 0.0))
        # -ss 放在 -i 前面：快速定位，新版 ffmpeg 会解码到准确的那一帧
        if await asyncio.to_thread(_run, [*base, "-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1", str(out)]) \
                and out.exists() and out.stat().st_size > 0:
            return
        out.unlink(missing_ok=True)
    # 最后一帧：从结尾前 1 秒开始逐帧覆盖写，留下的就是最后一帧
    ok = await asyncio.to_thread(_run, [*base, "-sseof", "-1", "-i", str(src), "-update", "1", str(out)])
    if not ok or not out.exists():
        raise FrameError("截帧失败")
