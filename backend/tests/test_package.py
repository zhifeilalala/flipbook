"""剪辑素材包：时间线排法、XML / FCPXML / SRT / CSV 内容，以及从数据库到文件夹 + zip 的整条流程。"""
import asyncio
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import pytest

from app.media.export import StreamInfo
from app.media.package import PackShot, fcp7_xml, fcpxml, plan, shot_csv, srt

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")


def _shots(tmp_path):
    a = tmp_path / "a.mp4"
    a.write_bytes(b"x")
    b = tmp_path / "b.mp4"
    b.write_bytes(b"x")
    return [
        PackShot(1, "1-1", "S01", "video", shot_duration=4, take_number=2, src=a, src_ext=".mp4", src_duration=5.0,
                 trim_in=1.0, trim_out=3.5, dialogue=[{"character": "博士", "line": "开始吧"}, {"character": "旁白", "line": "那天夜里"}],
                 sfx="雷声", description="实验室全景"),
        PackShot(2, "1-1", "S02", "missing", shot_duration=3, description="没拍的镜头", dialogue=[{"character": "", "line": "补拍"}]),
        PackShot(3, "1-2", "S01", "video", shot_duration=4, take_number=1, src=b, src_ext=".mp4", src_duration=4.0),
    ]


def _fill(clips):
    for c in clips:
        if c.shot.src:
            c.name = f"{c.shot.index:03d}_{c.shot.label}.mp4"
            c.file = c.shot.src


def test_plan_skip_and_hold(tmp_path):
    shots = _shots(tmp_path)
    infos = {1: StreamInfo(1280, 720, 25.0, True), 3: StreamInfo(1280, 720, 25.0, False)}
    clips, w, h, fps = plan(shots, infos, aspect="16:9", gaps="skip")
    assert (w, h, fps) == (1280, 720, 25)
    assert [(c.shot.index, c.start, c.length, c.src_in, c.src_frames) for c in clips] == [
        (1, 0, 63, 25, 125),          # 入点 1s=25 帧，1~3.5s 取 62.5→63 帧，素材总长 5s
        (3, 63, 100, 0, 100),
    ]
    held, *_ = plan(shots, infos, aspect="16:9", gaps="hold")
    assert [(c.shot.index, c.start, c.length) for c in held] == [(1, 0, 63), (2, 63, 75), (3, 138, 100)]
    # 没有探测信息：按画幅和默认 24 帧
    _, w, h, fps = plan(shots, {}, aspect="9:16", gaps="skip")
    assert (w, h, fps) == (1080, 1920, 24)


def test_timeline_files(tmp_path):
    shots = _shots(tmp_path)
    infos = {1: StreamInfo(1920, 1080, 24.0, True), 3: StreamInfo(1920, 1080, 24.0, False)}
    clips, w, h, fps = plan(shots, infos, aspect="16:9", gaps="hold")
    _fill(clips)

    x = ET.fromstring(fcp7_xml(clips, "测试 <项目>", w, h, fps).split("\n", 2)[2])
    seq = x.find("sequence")
    assert seq.findtext("name") == "测试 <项目>" and seq.findtext("rate/timebase") == "24"
    items = seq.findall("media/video/track/clipitem")
    assert [(int(i.findtext("start")), int(i.findtext("end")), int(i.findtext("in")), int(i.findtext("out"))) for i in items] == [
        (0, 60, 24, 84), (132, 228, 0, 96)]     # 中间留了 S02 的 3 秒（72 帧）空
    assert items[0].findtext("file/pathurl").startswith("file://localhost/")
    assert len(seq.findall("media/audio/track/clipitem")) == 1        # 只有第一段带声音

    f = ET.fromstring(fcpxml(clips, "测试", w, h, fps).split("\n", 2)[2])
    spine = f.find("library/event/project/sequence/spine")
    assert [e.tag for e in spine] == ["asset-clip", "gap", "asset-clip"]
    assert [e.get("offset") for e in spine] == ["0s", "60/24s", "132/24s"]
    assert spine[0].get("start") == "24/24s" and spine[0].get("duration") == "60/24s"
    assets = f.findall("resources/asset")
    assert assets[0].get("src").startswith("file:///") and assets[0].get("hasAudio") == "1"
    assert assets[1].get("hasAudio") is None

    sub = srt(clips, fps)
    assert "00:00:00,000 --> " in sub and "博士：开始吧" in sub and "\n那天夜里\n" in sub
    assert "00:00:02,500 --> 00:00:05,460\n补拍" in sub       # S02 留空的那 3 秒里

    rows = shot_csv(shots, clips, fps)
    assert rows.startswith("﻿序号,场次,镜头,状态")
    assert "未选用，时间线留空" in rows and "00:00:02:12" in rows and "雷声" in rows


async def _make_video(path: Path, seconds: float, audio: bool) -> None:
    args = ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc=size=640x360:rate=24:duration={seconds}"]
    if audio:
        args += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-c:a", "aac"]
    args += ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path)]
    subprocess.run(args, check=True)


@needs_ffmpeg
def test_package_from_project(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from tests.test_e2e import write_config

    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.db.models import Project, Scene, Shot, Take
    from app.domain.assets import ingest_file
    from app.main import app

    async def seed(state):
        v1, v2, img = tmp_path / "v1.mp4", tmp_path / "v2.mp4", tmp_path / "still.png"
        await _make_video(v1, 4, True)
        await _make_video(v2, 3, False)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=320x180",
                        "-frames:v", "1", str(img)], check=True)
        async with state.sessionmaker() as s:
            p = Project(name="素材包 测试", aspect="16:9")
            s.add(p)
            await s.flush()
            sc = Scene(project_id=p.id, code="1-1", order=0)
            s.add(sc)
            await s.flush()
            shots = [Shot(scene_id=sc.id, code=f"S0{i + 1}", order=i, duration=d, description=f"镜头{i + 1}",
                          dialogue=[{"character": "阿甲", "line": f"第{i + 1}句"}]) for i, d in enumerate([4, 2, 3])]
            s.add_all(shots)
            await s.flush()

            async def take(shot, src, n):
                a = await ingest_file(s, state.storage, src, project_id=p.id, source="generated", name=src.name)
                t = Take(shot_id=shot.id, number=n, provider="mock", status="done", output_asset_id=a.id)
                s.add(t)
                await s.flush()
                return t

            t1 = await take(shots[0], v1, 1)
            t1.trim_in, t1.trim_out = 0.5, 3.0
            await take(shots[0], v2, 2)                       # 备选
            shots[0].selected_take_id = t1.id
            shots[1].selected_take_id = (await take(shots[1], img, 1)).id   # 图片镜头
            # S03 没选用
            await s.commit()
            return p.id

    with TestClient(app) as c:
        state = app.state.fb
        pid = asyncio.run_coroutine_threadsafe(seed(state), c.portal._portal.loop).result() \
            if hasattr(c, "portal") and getattr(c.portal, "_portal", None) else c.portal.call(seed, state)
        assert c.get("/api/v1/export-package/defaults").json()["dest"]
        bad = c.post(f"/api/v1/projects/{pid}/export/package", json={"dest": "相对路径"})
        assert bad.status_code == 400 and bad.json()["code"] == "bad_dest"

        dest = tmp_path / "导出"
        r = c.post(f"/api/v1/projects/{pid}/export/package", json={"dest": str(dest), "gaps": "hold", "alternates": True})
        assert r.status_code == 202, r.text
        jid = r.json()["job"]["id"]
        for _ in range(300):
            st = c.get(f"/api/v1/exports/{jid}").json()
            if st["job"]["status"] != "running":
                break
            asyncio.run(asyncio.sleep(0.1))
        assert st["job"]["status"] == "done", st
        assert st["stats"]["clips"] == 2 and st["stats"]["missing"] == 1 and st["stats"]["alternates"] == 1
        folder = Path(st["folder"])
        assert folder.parent == dest and "_剪辑素材_" in folder.name
        media = sorted(p.name for p in (folder / "素材").iterdir() if p.is_file())
        assert media == ["001_1-1-S01_T1.mp4", "002_1-1-S02_T1.mp4"]
        assert (folder / "素材" / "原图" / "002_1-1-S02_T1.png").exists()
        assert (folder / "素材" / "备选" / "1-1-S01_T2.mp4").exists()
        # 原文件没被剪：拷出去的和素材库里的一样大
        assert (folder / "素材" / "001_1-1-S01_T1.mp4").stat().st_size == (tmp_path / "v1.mp4").stat().st_size

        x = ET.parse(next(folder.glob("*.xml"))).getroot()
        items = x.findall("sequence/media/video/track/clipitem")
        assert [(i.findtext("start"), i.findtext("end"), i.findtext("in"), i.findtext("out")) for i in items] == [
            ("0", "60", "12", "72"), ("60", "108", "0", "48")]
        assert len(x.findall("sequence/media/audio/track/clipitem")) == 1
        spine = ET.parse(next(folder.glob("*.fcpxml"))).getroot().find("library/event/project/sequence/spine")
        assert [e.tag for e in spine] == ["asset-clip", "asset-clip", "gap"]
        from urllib.parse import unquote, urlparse
        for a in ET.parse(next(folder.glob("*.fcpxml"))).getroot().findall("resources/asset"):
            assert Path(unquote(urlparse(a.get("src")).path).lstrip("/")).exists()     # 绝对路径，打开就能连上
        assert "阿甲：第3句" in (folder / "字幕_台词.srt").read_text(encoding="utf-8-sig")
        assert "未选用" in (folder / "镜头清单.csv").read_text(encoding="utf-8")

        # 静帧视频：镜头 2 秒 + 2 秒余量
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                              str(folder / "素材" / "002_1-1-S02_T1.mp4")], capture_output=True, text=True).stdout
        assert abs(float(out) - 4.0) < 0.2

        z = c.get(st["download_url"])
        assert z.status_code == 200 and z.headers["content-type"] == "application/zip"
        zp = tmp_path / "dl.zip"
        zp.write_bytes(z.content)
        names = zipfile.ZipFile(zp).namelist()
        assert f"{folder.name}/素材/001_1-1-S01_T1.mp4" in names and f"{folder.name}/说明.txt" in names

        jobs = c.get("/api/v1/jobs").json()
        assert any(j["id"] == jid and j["label"].startswith("导出剪辑素材") for j in jobs)

        # 没有选用的项目不让导出
        empty = c.post("/api/v1/projects", json={"name": "空"}).json()
        assert c.post(f"/api/v1/projects/{empty['id']}/export/package", json={"dest": str(dest)}).status_code == 400
    get_settings.cache_clear()
