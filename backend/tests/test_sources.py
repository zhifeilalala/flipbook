"""画面来源：AI 生成 / 界面动画 / 后期包装 / 复用。"""
import shutil
import subprocess

import pytest

from app.domain.sources import match_code, normalize_source


def test_normalize_source():
    assert normalize_source("AI 生成") == "ai"
    assert normalize_source("界面动画") == "ui"
    assert normalize_source("后期包装") == "post"
    assert normalize_source("AI 生成（复用）") == "reuse"
    assert normalize_source("界面动画（复用）") == "reuse"
    assert normalize_source("UI") == "ui"
    assert normalize_source("") is None and normalize_source(None) is None


def test_match_code():
    assert match_code("P03-18", "P03", "P03-18")
    assert match_code("P03-18", "P03", "18")
    assert match_code("1-2-S05", "1-2", "S05")
    assert match_code("S05", "1-2", "S05")
    assert not match_code("S06", "1-2", "S05")


pytestmark_api = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")


@pytestmark_api
def test_sources_api(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from tests.test_e2e import write_config

    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    clip = tmp_path / "ui.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24",
                    "-t", "4", "-pix_fmt", "yuv420p", str(clip)], check=True)

    with TestClient(app) as c:
        pid = c.post("/api/v1/projects", json={"name": "贬谪"}).json()["id"]
        p00 = c.post(f"/api/v1/projects/{pid}/scenes", json={"code": "P00"}).json()["id"]
        p03 = c.post(f"/api/v1/projects/{pid}/scenes", json={"code": "P03"}).json()["id"]

        def add(scene, code, desc, **patch):
            sh = c.post(f"/api/v1/projects/{pid}/shots", json={"scene_id": scene, "code": code, "description": desc,
                                                             "duration": patch.pop("duration", None),
                                                             "characters": patch.pop("characters", [])}).json()
            if patch:
                assert c.patch(f"/api/v1/shots/{sh['id']}", json=patch).status_code == 200
            return sh["id"]

        src = add(p03, "P03-18", "王安石守锅", characters=["王安石"], duration=3)
        add(p03, "P03-19", "群消息", source="界面动画", characters=["司马光"])
        add(p00, "P00-01", "黑屏打字", source="后期包装", duration=4)
        add(p00, "P00-11", "王安石坐着", reuse_of=src, duration=1)
        add(p00, "P00-13", "移出群聊", source="reuse", duration=1)
        # 场内顺序按添加顺序：把 P00 的镜头排好
        assert [x["code"] for x in c.get(f"/api/v1/projects/{pid}/scenes").json()[0]["shots"]] == ["P00-01", "P00-11", "P00-13"]

        def shots():
            return {s["code"]: s for sc in c.get(f"/api/v1/projects/{pid}/scenes").json() for s in sc["shots"]}

        s = shots()
        assert s["P00-01"]["source"] == "post" and s["P03-18"]["source"] == "ai"
        assert s["P00-11"]["reuse_of"] == s["P03-18"]["id"] and s["P00-11"]["reuse_label"] == "P03-18"
        assert s["P00-13"]["reuse_of"] is None

        # 待补清单：界面动画镜头里的角色不算
        needs = c.get("/api/v1/library/needs", params={"project_id": pid}).json()
        assert {n["name"] for n in needs} == {"王安石"}
        bare = c.get("/api/v1/library/bare-shots", params={"project_id": pid}).json()
        assert bare == []

        # 原镜头还没选用：复用镜头没东西可借
        assert s["P00-11"]["borrowed"] is False

        # 上传做好的文件当原镜头的成片 → 复用镜头借到，按自己的时长截 1 秒
        with open(clip, "rb") as f:
            r = c.post(f"/api/v1/shots/{s['P03-18']['id']}/takes/upload", files={"file": ("ui.mp4", f, "video/mp4")})
        assert r.status_code == 201, r.text
        take = r.json()
        assert take["selected"] and take["provider"] == "upload" and take["status"] == "done"
        c.patch(f"/api/v1/takes/{take['id']}/trim", json={"trim_in": 0.5, "trim_out": 3.5})
        s = shots()
        assert s["P03-18"]["status"] == "selected"
        b = s["P00-11"]
        assert b["borrowed"] and b["selected_url"] == s["P03-18"]["selected_url"]
        assert b["selected_trim_in"] == 0.5 and abs(b["selected_trim_out"] - 1.5) < 1e-6

        # 上传的 Take 不能原样重跑
        assert c.post(f"/api/v1/takes/{take['id']}/rerun").status_code == 400

        # 改来源、手动指定复用
        assert c.patch(f"/api/v1/shots/{s['P00-13']['id']}", json={"reuse_of": s["P03-18"]["id"]}).status_code == 200
        assert shots()["P00-13"]["borrowed"]
        assert c.patch(f"/api/v1/shots/{s['P00-13']['id']}", json={"reuse_of": s["P00-13"]["id"]}).status_code == 400
        assert c.patch(f"/api/v1/shots/{s['P00-13']['id']}", json={"source": "手绘"}).status_code == 400
        r = c.patch(f"/api/v1/shots/{s['P00-13']['id']}", json={"source": "ui"})
        assert r.json()["source"] == "ui" and r.json()["reuse_of"] is None

        # 粗剪导出的取段：后期包装镜头 hold 时是黑场，复用镜头用借来的那段
        from app.api.export import collect

        async def segs():
            async with app.state.fb.sessionmaker() as sess:
                return [(seg.kind, round(seg.dur, 2), round(seg.tin, 2)) for seg, _ in await collect(sess, pid, None, "hold")]

        got = c.portal.call(segs)
        assert got[0][0] == "black"
        assert got[1] == ("video", 1.0, 0.5)

        # 剪辑素材包：复用镜头借到原镜头的文件，界面动画镜头的空位写明待补
        from app.api.package import collect as pack_collect

        async def pack():
            async with app.state.fb.sessionmaker() as sess:
                return {x.label: x for x in await pack_collect(sess, app.state.fb, pid, None, False)}

        ps = c.portal.call(pack)
        assert ps["P00-P00-11"].kind == "video" and ps["P00-P00-11"].reuse_of == "P03-18"
        assert ps["P00-P00-11"].trim_in == 0.5
        assert ps["P00-P00-01"].kind == "missing" and ps["P00-P00-01"].gap_note == "后期包装 待补"
        assert ps["P03-P03-18"].gap_note == "未选用"
    get_settings.cache_clear()
