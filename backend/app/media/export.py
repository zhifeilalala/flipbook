"""粗剪导出：把各段统一成同样的尺寸 / 帧率 / 音频，再首尾相接成一个 mp4。

每段先单独转码（按入点出点截取、等比缩放加黑边、没声音的补静音），
参数完全一样，最后用 concat 直接拼接，不再二次转码。
"""
from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable, Literal


class ExportError(Exception):
    pass


@dataclass
class Segment:
    kind: Literal["video", "image", "black"]
    dur: float                      # 这一段在成片里多长（秒）
    path: Path | None = None
    tin: float = 0.0                # 视频从哪一秒开始取


@dataclass
class StreamInfo:
    width: int | None = None
    height: int | None = None
    fps: float | None = None
    has_audio: bool = False


SIZE_BY_ASPECT = {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080), "4:3": (1440, 1080), "3:4": (1080, 1440)}


def _exe(name: str) -> str:
    exe = shutil.which(name)
    if exe is None:
        raise ExportError(f"导出需要 {name}，请先安装 ffmpeg")
    return exe


def stream_info(path: Path) -> StreamInfo:
    p = subprocess.run([_exe("ffprobe"), "-v", "error", "-print_format", "json", "-show_streams", str(path)],
                       capture_output=True)
    info = StreamInfo()
    try:
        streams = json.loads(p.stdout or b"{}").get("streams", [])
    except json.JSONDecodeError:
        return info
    for s in streams:
        if s.get("codec_type") == "video" and info.width is None and "width" in s:
            info.width, info.height = int(s["width"]), int(s["height"])
            num, _, den = str(s.get("avg_frame_rate") or s.get("r_frame_rate") or "0/1").partition("/")
            try:
                f = float(num) / float(den or 1)
                info.fps = f if 1 <= f <= 120 else None
            except (ValueError, ZeroDivisionError):
                pass
        elif s.get("codec_type") == "audio":
            info.has_audio = True
    return info


def pick_format(infos: list[StreamInfo], aspect: str | None) -> tuple[int, int, int]:
    """输出尺寸取各段里最常见的那个（避免无谓放大），没有视频就按画幅；帧率同理，默认 24。"""
    sizes = Counter((i.width, i.height) for i in infos if i.width and i.height)
    if sizes:
        w, h = sizes.most_common(1)[0][0]
    else:
        w, h = SIZE_BY_ASPECT.get(aspect or "", (1920, 1080))
    fpss = Counter(round(i.fps) for i in infos if i.fps)
    fps = fpss.most_common(1)[0][0] if fpss else 24
    return w - w % 2, h - h % 2, int(fps)


def _segment_cmd(seg: Segment, info: StreamInfo | None, out: Path, w: int, h: int, fps: int) -> list[str]:
    ff = _exe("ffmpeg")
    d = f"{seg.dur:.3f}"
    fit = (f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,"
           f"setsar=1,fps={fps},format=yuv420p")
    silence = ["-f", "lavfi", "-t", d, "-i", "anullsrc=r=48000:cl=stereo"]
    cmd = [ff, "-y", "-loglevel", "error"]
    if seg.kind == "video":
        cmd += ["-ss", f"{seg.tin:.3f}", "-t", d, "-i", str(seg.path)]
        if info and info.has_audio:
            cmd += ["-filter_complex", f"[0:v]{fit}[v];[0:a:0]aresample=48000,aformat=channel_layouts=stereo,apad[a]",
                    "-map", "[v]", "-map", "[a]"]
        else:
            cmd += silence + ["-filter_complex", f"[0:v]{fit}[v]", "-map", "[v]", "-map", "1:a"]
    elif seg.kind == "image":
        cmd += ["-loop", "1", "-t", d, "-i", str(seg.path)] + silence
        cmd += ["-filter_complex", f"[0:v]{fit}[v]", "-map", "[v]", "-map", "1:a"]
    else:
        cmd += ["-f", "lavfi", "-t", d, "-i", f"color=c=black:s={w}x{h}:r={fps}"] + silence
        cmd += ["-filter_complex", "[0:v]format=yuv420p[v]", "-map", "[v]", "-map", "1:a"]
    cmd += ["-t", d, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-r", str(fps),
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
            "-video_track_timescale", "90000", str(out)]
    return cmd


def _run(cmd: list[str]) -> None:
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0:
        msg = (p.stderr or b"").decode("utf-8", "replace").strip().splitlines()
        raise ExportError("ffmpeg 出错：" + (msg[-1] if msg else f"退出码 {p.returncode}"))


async def render(segments: list[Segment], out: Path, work: Path, *, aspect: str | None = None,
                 on_progress: Callable[[float], Awaitable[bool]] | None = None) -> None:
    """on_progress(0~1) 返回 False 表示用户取消了。"""
    if not segments:
        raise ExportError("没有可导出的片段")
    work.mkdir(parents=True, exist_ok=True)
    infos = [await asyncio.to_thread(stream_info, s.path) if s.kind == "video" and s.path else None for s in segments]
    w, h, fps = pick_format([i for i in infos if i], aspect)
    total = sum(s.dur for s in segments) or 1
    done = 0.0
    parts: list[Path] = []
    for n, (seg, info) in enumerate(zip(segments, infos)):
        if seg.path is not None and not seg.path.exists():
            raise ExportError(f"找不到第 {n + 1} 段的文件")
        part = work / f"part_{n:04d}.mp4"
        await asyncio.to_thread(_run, _segment_cmd(seg, info, part, w, h, fps))
        parts.append(part)
        done += seg.dur
        if on_progress and not await on_progress(0.95 * done / total):
            raise asyncio.CancelledError
    lst = work / "list.txt"
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    await asyncio.to_thread(_run, [_exe("ffmpeg"), "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
                                   "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(out)])
    if on_progress:
        await on_progress(1.0)
