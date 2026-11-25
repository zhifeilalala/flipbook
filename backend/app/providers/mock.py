"""假模型：等几秒，返回一段 ffmpeg 生成的测试视频（或测试图）。

用来开发界面和队列，不用每次都真的调用模型。external_id 里带着创建时间和参数，
所以后端重启后照样能接着「轮询」。
"""
from __future__ import annotations

import asyncio
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

from app.providers.base import (
    Capabilities,
    GenRequest,
    Health,
    JobStatus,
    ProviderError,
    RemoteFile,
    State,
)

SIZES = {"16:9": (1280, 720), "9:16": (720, 1280), "1:1": (960, 960)}


class MockProvider:
    def __init__(self, id: str, name: str = "Mock", *, delay: float = 6.0, fail_rate: float = 0.0,
                 work_dir: Path | None = None, **_: object):
        self.id = id
        self.name = name or "Mock"
        self.delay = float(delay)
        self.fail_rate = float(fail_rate)
        self.work_dir = Path(work_dir or tempfile.gettempdir()) / "flipbook-mock"
        self._canceled: set[str] = set()

    def capabilities(self) -> Capabilities:
        return Capabilities(
            step_kinds={"video", "keyframe"},
            slots={"reference": 6, "first_frame": 1, "last_frame": 1, "audio": 2},
            durations=[4, 6, 10],
            aspects=list(SIZES),
            max_parallel=4,
        )

    async def health(self) -> Health:
        if shutil.which("ffmpeg") is None:
            return Health(ok=False, message="找不到 ffmpeg，Mock 无法生成测试视频")
        return Health(ok=True, message="就绪")

    async def submit(self, req: GenRequest) -> str:
        aspect = req.aspect if req.aspect in SIZES else "16:9"
        duration = req.duration or 4
        kind = "image" if req.step_kind == "keyframe" else "video"
        # 用 _ 分隔，方便当文件名；第 1 段是创建时间（毫秒）
        return f"{int(time.time() * 1000)}_{kind}_{duration:g}_{aspect.replace(':', 'x')}_{uuid.uuid4().hex[:8]}"

    def _parse(self, external_id: str) -> tuple[float, str, float, str]:
        try:
            ts, kind, dur, aspect, _ = external_id.split("_")
            return int(ts) / 1000, kind, float(dur), aspect.replace("x", ":")
        except ValueError as e:
            raise ProviderError(f"无法识别的 mock 任务 id：{external_id}", retryable=False) from e

    async def status(self, external_id: str) -> JobStatus:
        if external_id in self._canceled:
            return JobStatus(state=State.canceled)
        created, *_ = self._parse(external_id)
        elapsed = time.time() - created
        if elapsed < self.delay * 0.15:
            return JobStatus(state=State.queued)
        if elapsed < self.delay:
            return JobStatus(state=State.running, progress=round(elapsed / self.delay, 2))
        if self.fail_rate and (int(created * 1000) % 100) < self.fail_rate * 100:
            return JobStatus(state=State.failed, message="Mock 模拟的失败")
        return JobStatus(state=State.done, progress=1.0)

    async def fetch(self, external_id: str) -> list[RemoteFile]:
        _, kind, duration, aspect = self._parse(external_id)
        w, h = SIZES.get(aspect, SIZES["16:9"])
        self.work_dir.mkdir(parents=True, exist_ok=True)
        if kind == "image":
            out = self.work_dir / f"{external_id}.png"
            args = ["-f", "lavfi", "-i", f"testsrc2=size={w}x{h}", "-frames:v", "1"]
        else:
            out = self.work_dir / f"{external_id}.mp4"
            args = ["-f", "lavfi", "-i", f"testsrc2=size={w}x{h}:rate=24",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                    "-t", f"{duration:g}", "-c:v", "libx264", "-preset", "veryfast",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]
        if not out.exists():
            await _ffmpeg([*args, str(out)])
        return [RemoteFile(url=out.resolve().as_uri(), filename=out.name, kind=kind)]

    async def cancel(self, external_id: str) -> None:
        self._canceled.add(external_id)


async def _ffmpeg(args: list[str]) -> None:
    exe = shutil.which("ffmpeg")
    if exe is None:
        raise ProviderError("找不到 ffmpeg，请先安装并加入 PATH", retryable=False)
    # 用线程跑 subprocess.run，而不是 asyncio 子进程：
    # Windows 上 uvicorn --reload 会切到不支持子进程的事件循环
    proc = await asyncio.to_thread(
        subprocess.run, [exe, "-y", "-loglevel", "error", *args], capture_output=True,
    )
    if proc.returncode != 0:
        raise ProviderError(f"ffmpeg 失败：{proc.stderr.decode(errors='ignore')[-500:]}", retryable=False)
