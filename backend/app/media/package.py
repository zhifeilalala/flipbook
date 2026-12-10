"""剪辑素材包：把选用的成片原样拷出来，再写剪辑软件能直接打开的时间线。

和「导出 mp4」不同，这里不剪、不转码视频：
- 素材/      每个镜头选用的原始文件，按顺序编号（001_1-1-S01_T2.mp4），没剪掉的部分都还在，剪辑时可以往外拖
- 时间线     FCP7 XML（Premiere / DaVinci Resolve / 剪映专业版）和 FCPXML（Final Cut Pro / DaVinci Resolve），
             入点出点按粗剪设好，镜头首尾相接
- 字幕_台词.srt   台词 / 旁白按时间线位置排好
- 镜头清单.csv    每个镜头的时码、源入出点、画面描述、台词、音效、接法；没选用的镜头也列出来
图片镜头（选用的是一张图）转成一段按镜头时长的静帧 mp4（多留 2 秒余量），原图也一起放进 素材/原图/。

这个模块只管写文件，不碰数据库；收集镜头在 app.api.package 里。
"""
from __future__ import annotations

import asyncio
import csv
import io
import shutil
import subprocess
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Awaitable, Callable, Literal
from urllib.parse import quote
from xml.sax.saxutils import escape, quoteattr

from app.media.export import SIZE_BY_ASPECT, ExportError, StreamInfo, stream_info

STILL_HANDLE = 2.0          # 图片转出的静帧视频比镜头多留几秒，剪辑时能拉长
DEFAULT_FPS = 24


@dataclass
class PackShot:
    """一个镜头。kind=missing 表示没选用（或选用的文件找不到）。"""
    index: int                                  # 第几个镜头，从 1 开始
    scene_code: str
    shot_code: str
    kind: Literal["video", "image", "missing"]
    shot_duration: float | None = None          # 分镜里写的时长
    take_number: int | None = None
    src: Path | None = None                     # 选用的原始文件
    src_ext: str = ""
    src_duration: float | None = None           # 视频总长（数据库里记的，ffprobe 拿不到时用）
    width: int | None = None
    height: int | None = None
    trim_in: float | None = None
    trim_out: float | None = None
    description: str = ""
    camera: str = ""
    dialogue: list = field(default_factory=list)   # [{character, line}]
    sfx: str = ""
    link: str | None = None
    alternates: list[tuple[int, Path, str]] = field(default_factory=list)   # 没选用的其他 Take：(编号, 文件, 扩展名)
    source: str = ""                            # 画面来源：AI 生成 / 界面动画 / 后期包装 / 复用
    reuse_of: str | None = None                 # 复用镜头借的是哪个镜头的成片（编号）

    @property
    def gap_note(self) -> str:
        """空隙上写什么：非 AI 镜头写明要补什么，剪辑时一眼看出这里该放界面动画还是字幕卡。"""
        return f"{self.source} 待补" if self.source and self.source != "AI 生成" else "未选用"

    @property
    def label(self) -> str:
        parts = [p for p in (self.scene_code, self.shot_code) if p]
        return "-".join(parts) or f"镜头{self.index}"


@dataclass
class Clip:
    """时间线上的一段（帧为单位，按时间线帧率）。"""
    shot: PackShot
    start: int                   # 在时间线上的起点
    length: int                  # 在时间线上的长度
    file: Path | None = None     # 素材包里的文件（缺失镜头为空，时间线上是空隙）
    name: str = ""
    src_in: int = 0              # 源文件里的入点（帧）
    src_frames: int = 0          # 源文件总长（帧）
    info: StreamInfo | None = None

    @property
    def end(self) -> int:
        return self.start + self.length


LINK_NAMES = {"continuous": "动作连续", "match": "换机位", "cut": "跳切", "new": "换场"}


# ---------------------------------------------------------------- 工具


def _ff(name: str) -> str | None:
    return shutil.which(name)


def _clean(s: str) -> str:
    from app.domain.naming import clean
    return clean(s)


def timecode(frames: int, fps: int) -> str:
    s, f = divmod(max(0, frames), fps)
    return f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d}:{f:02d}"


def srt_time(sec: float) -> str:
    ms = int(round(max(0.0, sec) * 1000))
    s, ms = divmod(ms, 1000)
    return f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d},{ms:03d}"


def _rt(frames: int, fps: int) -> str:
    """FCPXML 的有理数时间：96/24s。"""
    return "0s" if frames == 0 else f"{frames}/{fps}s"


def _xmeml_url(p: Path) -> str:
    # Premiere 习惯 file://localhost/D:/...；中文和空格按 UTF-8 百分号编码
    return "file://localhost/" + quote(p.resolve().as_posix().lstrip("/"), safe="/:")


def _dialogue_text(d) -> str:
    if isinstance(d, dict):
        who, line = (d.get("character") or "").strip(), (d.get("line") or "").strip()
    else:
        who, line = "", str(d).strip()
    if not line:
        return ""
    return f"{who}：{line}" if who and who not in ("旁白", "VO", "画外音") else line


# ---------------------------------------------------------------- 排时间线


def plan(shots: list[PackShot], infos: dict[int, StreamInfo], *, aspect: str | None, gaps: str) -> tuple[list[Clip], int, int, int]:
    """按顺序排好每段，返回 (clips, 宽, 高, 帧率)。clips 里缺失镜头只在 gaps=hold 时出现（作空隙）。"""
    vids = [infos[s.index] for s in shots if s.kind == "video" and s.index in infos]
    sizes = Counter((i.width, i.height) for i in vids if i.width and i.height)
    sizes.update((s.width, s.height) for s in shots if s.kind == "video" and s.index not in infos and s.width and s.height)
    w, h = sizes.most_common(1)[0][0] if sizes else SIZE_BY_ASPECT.get(aspect or "", (1920, 1080))
    fpss = Counter(round(i.fps) for i in vids if i.fps)
    fps = int(fpss.most_common(1)[0][0]) if fpss else DEFAULT_FPS
    w, h = w - w % 2, h - h % 2

    clips: list[Clip] = []
    pos = 0
    for sh in shots:
        if sh.kind == "video":
            full = sh.src_duration or (sh.shot_duration or 5)
            tin = min(max(0.0, sh.trim_in or 0.0), full)
            tout = min(sh.trim_out if sh.trim_out is not None else full, full)
            src_in = int(round(tin * fps))
            src_frames = max(int(round(full * fps)), src_in + 1)
            length = max(1, min(int(round(tout * fps)) - src_in, src_frames - src_in))   # 入点出点各自对齐到帧
            clips.append(Clip(sh, pos, length, src_in=src_in, src_frames=src_frames, info=infos.get(sh.index)))
        elif sh.kind == "image":
            length = max(1, int(round((sh.shot_duration or 3) * fps)))
            clips.append(Clip(sh, pos, length, src_frames=length + int(STILL_HANDLE * fps)))
        elif gaps == "hold":
            clips.append(Clip(sh, pos, max(1, int(round((sh.shot_duration or 3) * fps)))))
        else:
            continue
        pos = clips[-1].end
    return clips, w, h, fps


# ---------------------------------------------------------------- 时间线文件


def fcp7_xml(clips: list[Clip], name: str, w: int, h: int, fps: int) -> str:
    """FCP7 XML（xmeml v4）：Premiere「导入」、DaVinci「导入时间线」、剪映专业版「导入 XML」都认。"""
    total = clips[-1].end if clips else 0
    rate = f"<rate><timebase>{fps}</timebase><ntsc>FALSE</ntsc></rate>"
    vchar = (f"<samplecharacteristics>{rate}<width>{{w}}</width><height>{{h}}</height><anamorphic>FALSE</anamorphic>"
             "<pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>")
    achar = "<samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics>"
    v_items, a_items = [], []
    n = 0
    for c in clips:
        if c.file is None:
            continue                     # 空隙：时间线上留空就行
        n += 1
        info = c.info or StreamInfo()
        has_audio = info.has_audio
        fw, fh = info.width or w, info.height or h
        fid, vid, aid = f"file-{n}", f"clipitem-v{n}", f"clipitem-a{n}"
        nm = escape(c.name)
        audio_media = f"<audio>{achar}<channelcount>2</channelcount></audio>" if has_audio else ""
        file_el = (f'<file id="{fid}"><name>{nm}</name><pathurl>{escape(_xmeml_url(c.file))}</pathurl>{rate}'
                   f"<duration>{c.src_frames}</duration>"
                   f"<timecode>{rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>"
                   f"<media><video>{vchar.format(w=fw, h=fh)}</video>{audio_media}</media></file>")
        common = (f"<name>{nm}</name><enabled>TRUE</enabled><duration>{c.src_frames}</duration>{rate}"
                  f"<start>{c.start}</start><end>{c.end}</end><in>{c.src_in}</in><out>{c.src_in + c.length}</out>")
        links = ""
        if has_audio:
            links = (f"<link><linkclipref>{vid}</linkclipref><mediatype>video</mediatype><trackindex>1</trackindex><clipindex>{n}</clipindex></link>"
                     f"<link><linkclipref>{aid}</linkclipref><mediatype>audio</mediatype><trackindex>1</trackindex><clipindex>{n}</clipindex></link>")
        label = f"{c.shot.label}{f' T{c.shot.take_number}' if c.shot.take_number else ''}"
        v_items.append(f'<clipitem id="{vid}"><masterclipid>masterclip-{n}</masterclipid>{common}{file_el}'
                       f"<comments><mastercomment1>{escape(label)}</mastercomment1></comments>{links}</clipitem>")
        if has_audio:
            a_items.append(f'<clipitem id="{aid}"><masterclipid>masterclip-{n}</masterclipid>{common}<file id="{fid}"/>'
                           f"<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>{links}</clipitem>")
    audio_track = f"<track>{''.join(a_items)}</track>" if a_items else ""
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">'
            f'<sequence id="sequence-1"><name>{escape(name)}</name><duration>{total}</duration>{rate}'
            f"<timecode>{rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>"
            f"<media><video><format>{vchar.format(w=w, h=h)}</format><track>{''.join(v_items)}</track></video>"
            f"<audio><numOutputChannels>2</numOutputChannels><format>{achar}</format>{audio_track}</audio></media>"
            "</sequence></xmeml>\n")


def fcpxml(clips: list[Clip], name: str, w: int, h: int, fps: int) -> str:
    """FCPXML 1.8：Final Cut Pro「导入 XML」、DaVinci「导入时间线」都认。"""
    total = clips[-1].end if clips else 0
    res = [f'<format id="r0" frameDuration="1/{fps}s" width="{w}" height="{h}"/>']
    spine = []
    n = 0
    for c in clips:
        if c.file is None:
            spine.append(f'<gap name={quoteattr(c.shot.label + " " + c.shot.gap_note)} offset="{_rt(c.start, fps)}" start="0s" '
                         f'duration="{_rt(c.length, fps)}"/>')
            continue
        n += 1
        info = c.info or StreamInfo()
        aid = f"a{n}"
        audio = ' hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"' if info.has_audio else ""
        res.append(f'<asset id="{aid}" name={quoteattr(c.name)} src={quoteattr(c.file.resolve().as_uri())} start="0s" '
                   f'duration="{_rt(c.src_frames, fps)}" hasVideo="1" format="r0"{audio}/>')
        spine.append(f'<asset-clip ref="{aid}" name={quoteattr(c.name)} offset="{_rt(c.start, fps)}" '
                     f'start="{_rt(c.src_in, fps)}" duration="{_rt(c.length, fps)}" format="r0" tcFormat="NDF">'
                     f'<marker start="{_rt(c.src_in, fps)}" duration="1/{fps}s" value={quoteattr(c.shot.label)}/></asset-clip>')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="1.8">'
            f"<resources>{''.join(res)}</resources>"
            f'<library><event name="Flipbook"><project name={quoteattr(name)}>'
            f'<sequence format="r0" duration="{_rt(total, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">'
            f"<spine>{''.join(spine)}</spine></sequence></project></event></library></fcpxml>\n")


def srt(clips: list[Clip], fps: int) -> str:
    """台词 / 旁白：每个镜头的几句按字数分摊这个镜头在时间线上的时长。"""
    out, n = [], 0
    for c in clips:
        lines = [t for t in (_dialogue_text(d) for d in (c.shot.dialogue or [])) if t]
        if not lines:
            continue
        t0, span = c.start / fps, c.length / fps
        weights = [max(len(t), 1) for t in lines]
        acc = 0
        for t, wt in zip(lines, weights):
            a = t0 + span * acc / sum(weights)
            acc += wt
            b = t0 + span * acc / sum(weights)
            n += 1
            out.append(f"{n}\n{srt_time(a)} --> {srt_time(b - 0.04 if b - a > 0.2 else b)}\n{t}\n")
    return "\n".join(out)


def shot_csv(shots: list[PackShot], clips: list[Clip], fps: int) -> str:
    """镜头清单（UTF-8 带 BOM，Excel 直接打开不乱码）。没选用的镜头也在里面，状态写明。"""
    by_index = {c.shot.index: c for c in clips}
    buf = io.StringIO()
    wr = csv.writer(buf)
    wr.writerow(["序号", "场次", "镜头", "状态", "画面来源", "文件", "Take", "时间线入点", "时间线出点", "时长(秒)",
                 "源入点(秒)", "源出点(秒)", "素材总长(秒)", "接法", "画面描述", "运镜", "台词/旁白", "音效"])
    for sh in shots:
        c = by_index.get(sh.index)
        status = {"video": "视频", "image": "图片(已转静帧视频)", "missing": sh.gap_note}[sh.kind]
        if sh.reuse_of:
            status += f"（用 {sh.reuse_of} 的成片）"
        if sh.kind == "missing":
            status += "，时间线留空" if c else "，时间线跳过"
        placed = c is not None
        has_file = placed and c.file is not None
        wr.writerow([
            sh.index, sh.scene_code, sh.shot_code, status, sh.source,
            f"素材/{c.name}" if has_file else "", f"T{sh.take_number}" if sh.take_number else "",
            timecode(c.start, fps) if placed else "", timecode(c.end, fps) if placed else "",
            f"{c.length / fps:.2f}" if placed else (f"{sh.shot_duration:g}" if sh.shot_duration else ""),
            f"{c.src_in / fps:.2f}" if has_file else "", f"{(c.src_in + c.length) / fps:.2f}" if has_file else "",
            f"{c.src_frames / fps:.2f}" if has_file else "",
            LINK_NAMES.get(sh.link or "", sh.link or ""), sh.description, sh.camera,
            "\n".join(t for t in (_dialogue_text(d) for d in sh.dialogue or []) if t), sh.sfx,
        ])
    return "\ufeff" + buf.getvalue()


def readme(name: str, w: int, h: int, fps: int, clips: list[Clip], shots: list[PackShot], folder: Path) -> str:
    missing = [s for s in shots if s.kind == "missing"]
    total = (clips[-1].end if clips else 0) / fps
    lines = [
        f"{name}",
        "=" * 40,
        f"时间线：{w}×{h}，{fps} fps，共 {len([c for c in clips if c.file])} 段，约 {total:.1f} 秒",
        f"导出位置：{folder}",
        "",
        "文件说明",
        "  素材/                     每个镜头选用的原始文件，按顺序编号；视频没有剪短，粗剪的入点出点写在时间线里，可以往外拖",
        "  素材/原图/                图片镜头的原图（时间线用的是同名的静帧 mp4）",
        "  素材/备选/                （勾选时）其他没选用的 Take",
        "  时间线_Premiere_达芬奇_剪映.xml   FCP7 XML 时间线",
        "  时间线_FinalCut_达芬奇.fcpxml     FCPXML 1.8 时间线",
        "  字幕_台词.srt             台词 / 旁白字幕，时间对齐时间线",
        "  镜头清单.csv              每个镜头的时码、入出点、画面描述、台词、音效（Excel 可直接打开）",
        "",
        "怎么导入",
        "  Premiere Pro：文件 → 导入，选 .xml，会生成一个序列；字幕把 .srt 拖进项目再拖到时间线",
        "  DaVinci Resolve：文件 → 导入 → 时间线，选 .xml 或 .fcpxml，按提示用默认选项即可；"
        "字幕在媒体池右键导入 .srt",
        "  Final Cut Pro：文件 → 导入 → XML，选 .fcpxml；字幕用 文件 → 导入 → 字幕",
        "  剪映专业版：菜单 → 导入 → XML 文件（新版本支持），或者把 素材/ 里的文件全选拖进时间线，"
        "文件名已按顺序编号；字幕在「文本 → 本地字幕」导入 .srt",
        "",
        "如果移动或解压到了别的位置：时间线里记的是原来的绝对路径，剪辑软件会提示素材离线，",
        "用「重新链接 / Relink」指到新的 素材/ 文件夹即可，文件名不变，一次就能全部连上。",
    ]
    todo = [s for s in missing if s.gap_note != "未选用"]
    ai_missing = [s for s in missing if s.gap_note == "未选用"]
    if todo:
        lines += ["", f"要在剪辑软件里补的镜头（界面动画 / 后期包装等，{len(todo)} 个）：" +
                  "、".join(f"{s.label}（{s.source}）" for s in todo)]
    if ai_missing:
        lines += ["", f"没选用的镜头（{len(ai_missing)} 个，见镜头清单）：" + "、".join(s.label for s in ai_missing)]
    return "\r\n".join(lines) + "\r\n"


# ---------------------------------------------------------------- 写素材包


def _still_to_video(img: Path, out: Path, dur: float, w: int, h: int, fps: int) -> None:
    ff = _ff("ffmpeg")
    if ff is None:
        raise ExportError("图片镜头要转成静帧视频，需要 ffmpeg，请先安装")
    fit = (f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,"
           f"setsar=1,format=yuv420p")
    p = subprocess.run([ff, "-y", "-loglevel", "error", "-loop", "1", "-framerate", str(fps), "-t", f"{dur:.3f}",
                        "-i", str(img), "-vf", fit, "-r", str(fps), "-c:v", "libx264", "-preset", "veryfast",
                        "-tune", "stillimage", "-crf", "18", "-movflags", "+faststart", str(out)], capture_output=True)
    if p.returncode != 0:
        msg = (p.stderr or b"").decode("utf-8", "replace").strip().splitlines()
        raise ExportError("图片转视频出错：" + (msg[-1] if msg else f"退出码 {p.returncode}"))


async def build(shots: list[PackShot], folder: Path, *, name: str, aspect: str | None, gaps: str = "skip",
                on_progress: Callable[[float], Awaitable[bool]] | None = None) -> dict:
    """写出整个素材包到 folder（应当是新建的空文件夹）。on_progress 返回 False 表示取消。返回统计。"""
    usable = [s for s in shots if s.kind != "missing"]
    if not usable:
        raise ExportError("没有选用的成片可以导出")
    for s in usable:
        if s.src is None or not s.src.exists():
            raise ExportError(f"找不到镜头 {s.label} 选用的文件")
    media = folder / "素材"
    media.mkdir(parents=True, exist_ok=True)

    probe = _ff("ffprobe") is not None
    infos: dict[int, StreamInfo] = {}
    for s in usable:
        if s.kind == "video" and probe:
            infos[s.index] = await asyncio.to_thread(stream_info, s.src)
    clips, w, h, fps = plan(shots, infos, aspect=aspect, gaps=gaps)

    # 进度按要拷的字节数算，图片转视频算成 5MB 的工作量
    alt_files = [(s, n, p, ext) for s in shots for (n, p, ext) in s.alternates if p.exists()]
    weight = {id(c): (c.shot.src.stat().st_size if c.shot.kind == "video" else 5_000_000) for c in clips if c.shot.src}
    total = sum(weight.values()) + sum(p.stat().st_size for _, _, p, _ in alt_files) or 1
    done = 0

    async def step(n: int) -> None:
        nonlocal done
        done += n
        if on_progress and not await on_progress(0.95 * done / total):
            raise asyncio.CancelledError

    width = max(3, len(str(len(shots))))
    for c in clips:
        sh = c.shot
        if sh.src is None:
            continue
        stem = f"{sh.index:0{width}d}_{_clean(sh.label)}{f'_T{sh.take_number}' if sh.take_number else ''}"
        if sh.kind == "video":
            c.name = stem + (sh.src_ext or sh.src.suffix or ".mp4")
            c.file = media / c.name
            await asyncio.to_thread(shutil.copyfile, sh.src, c.file)
        else:
            (media / "原图").mkdir(exist_ok=True)
            await asyncio.to_thread(shutil.copyfile, sh.src, media / "原图" / (stem + (sh.src_ext or sh.src.suffix)))
            c.name = stem + ".mp4"
            c.file = media / c.name
            await asyncio.to_thread(_still_to_video, sh.src, c.file, c.src_frames / fps, w, h, fps)
            c.info = StreamInfo(width=w, height=h, fps=fps, has_audio=False)
        await step(weight[id(c)])

    for s, n, p, ext in alt_files:
        (media / "备选").mkdir(exist_ok=True)
        await asyncio.to_thread(shutil.copyfile, p, media / "备选" / f"{_clean(s.label)}_T{n}{ext or p.suffix}")
        await step(p.stat().st_size)

    (folder / "时间线_Premiere_达芬奇_剪映.xml").write_text(fcp7_xml(clips, name, w, h, fps), encoding="utf-8")
    (folder / "时间线_FinalCut_达芬奇.fcpxml").write_text(fcpxml(clips, name, w, h, fps), encoding="utf-8")
    sub = srt(clips, fps)
    if sub:
        (folder / "字幕_台词.srt").write_text(sub, encoding="utf-8-sig")
    (folder / "镜头清单.csv").write_text(shot_csv(shots, clips, fps), encoding="utf-8", newline="")
    (folder / "说明.txt").write_text(readme(name, w, h, fps, clips, shots, folder), encoding="utf-8-sig")
    return {"clips": len([c for c in clips if c.file]), "missing": len(shots) - len(usable),
            "alternates": len(alt_files), "width": w, "height": h, "fps": fps,
            "duration": round((clips[-1].end if clips else 0) / fps, 2), "subtitles": bool(sub)}


def zip_folder(folder: Path, out: Path) -> None:
    """视频本来就是压缩过的，直接存（不再压缩），快。"""
    import zipfile

    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
        for p in sorted(folder.rglob("*")):
            if p.is_file():
                z.write(p, Path(folder.name) / p.relative_to(folder))
