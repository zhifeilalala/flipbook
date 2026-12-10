"""端到端：用 Mock 模型走完「建镜头 → 生成 → 轮询 → 下载 → 入库 → 选定」。

需要装好依赖（pip install -e ".[dev]"）和 ffmpeg；缺了会自动跳过。
"""
import asyncio
import shutil

import pytest

pytest.importorskip("sqlalchemy")
pytest.importorskip("aiosqlite")
pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")


def write_config(tmp_path):
    cfg = tmp_path / "config.toml"
    cfg.write_text(
        '[database]\nurl = "sqlite+aiosqlite:///./data/t.db"\n'
        '[storage]\nroot = "./data/storage"\n'
        '[worker]\npoll_interval = 0.2\n'
        '[[providers]]\nid = "mock"\nadapter = "mock"\ndelay = 0.6\n',
        encoding="utf-8",
    )
    return cfg


def test_generate_with_mock(tmp_path):
    from app.config import load_settings
    from app.db.models import Asset, Lineage, Project, Scene, Shot, Take
    from app.domain.assets import ingest_file
    from app.domain.generation import enqueue_generation
    from app.state import build_state
    from sqlalchemy import select

    async def run():
        state = await build_state(load_settings(write_config(tmp_path)))
        async with state.sessionmaker() as s:
            p = Project(name="测试")
            s.add(p)
            await s.flush()
            sc = Scene(project_id=p.id, code="1-1")
            s.add(sc)
            await s.flush()
            shot = Shot(scene_id=sc.id, code="S01", description="甲虫啃叶", duration=4)
            s.add(shot)
            ref = tmp_path / "k2.png"
            ref.write_bytes(b"\x89PNG fake")
            a = await ingest_file(s, state.storage, ref, project_id=p.id)
            await s.flush()
            takes = await enqueue_generation(s, state.registry, shot, provider_id="mock", count=2, seed=10,
                                             aspect="16:9", slots={"first_frame": [a.id]})
            await s.commit()
            ids, shot_id, ref_id = [t.id for t in takes], shot.id, a.id

        await state.worker.run_until_idle(timeout=60)

        async with state.sessionmaker() as s:
            takes = [await s.get(Take, i) for i in ids]
            assert [t.status for t in takes] == ["done", "done"]
            assert [t.seed for t in takes] == [10, 11]
            out = await s.get(Asset, takes[0].output_asset_id)
            assert out.kind == "video" and out.source == "generated"
            assert state.storage.local_path(out.storage_key).exists()
            lin = (await s.execute(select(Lineage).where(Lineage.take_id == ids[0]))).scalars().all()
            assert [(x.parent_asset_id, x.role) for x in lin] == [(ref_id, "first_frame")]
            assert (await s.get(Shot, shot_id)).status == "review"
        await state.engine.dispose()

    asyncio.run(run())


def test_api_smoke(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        assert c.get("/api/v1/health").json() == {"ok": True}
        assert c.get("/api/v1/providers").json()[0]["id"] == "mock"
        p = c.post("/api/v1/projects", json={"name": "API 测试"}).json()
        shot = c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "测试镜头", "duration": 4}).json()
        assert shot["code"] == "S01"
        bad = c.post(f"/api/v1/shots/{shot['id']}/generate", json={"provider": "nope"})
        assert bad.status_code == 400 and bad.json()["code"] == "generation_rejected"
        takes = c.post(f"/api/v1/shots/{shot['id']}/generate", json={"provider": "mock", "count": 1}).json()
        assert takes[0]["status"] == "queued"
        for _ in range(100):
            t = c.get(f"/api/v1/shots/{shot['id']}/takes").json()[0]
            if t["status"] in ("done", "failed"):
                break
            asyncio.run(asyncio.sleep(0.1))
        assert t["status"] == "done", t
        assert c.get(t["output"]["url"]).status_code == 200
        assert t["output"]["name"] == "1-S01_T1.mp4"      # 带场号镜头号，导出不重名
        # 粗剪：设入点出点，场次列表里带上；跟整段一样就算没剪；出点早于入点报错
        tr = c.patch(f"/api/v1/takes/{t['id']}/trim", json={"trim_in": 0.5, "trim_out": 2.5})
        assert tr.status_code == 200, tr.text
        assert (tr.json()["trim_in"], tr.json()["trim_out"]) == (0.5, 2.5)
        assert c.patch(f"/api/v1/takes/{t['id']}/trim", json={"trim_in": 2, "trim_out": 1}).status_code == 400
        full = c.patch(f"/api/v1/takes/{t['id']}/trim", json={"trim_in": 0, "trim_out": 999}).json()
        assert (full["trim_in"], full["trim_out"]) == (None, None)
        c.patch(f"/api/v1/takes/{t['id']}/trim", json={"trim_in": 1, "trim_out": None})
        # 截帧预览：只返回图片，不进素材库
        before = len(c.get(f"/api/v1/assets?project_id={p['id']}").json())
        pv = c.get(f"/api/v1/takes/{t['id']}/frame", params={"time": 1.0})
        assert pv.status_code == 200 and pv.headers["content-type"] == "image/png" and pv.content[1:4] == b"PNG"
        assert c.get(f"/api/v1/takes/{t['id']}/frame", params={"last": "true"}).status_code == 200
        assert len(c.get(f"/api/v1/assets?project_id={p['id']}").json()) == before
        # 截帧：指定时间、最后一帧，都进本项目素材库，来历指向成片
        f1 = c.post(f"/api/v1/takes/{t['id']}/frame", json={"time": 1.0})
        assert f1.status_code == 201, f1.text
        f1 = f1.json()
        assert f1["kind"] == "image" and f1["source"] == "frame" and f1["project_id"] == p["id"]
        assert f1["width"] and f1["name"].endswith("_T1_1.00s.png")
        assert c.get(f1["url"]).status_code == 200
        fl = c.post(f"/api/v1/takes/{t['id']}/frame", json={"last": True}).json()
        assert fl["name"].endswith("_尾帧.png") and fl["id"] != f1["id"]
        late = c.post(f"/api/v1/takes/{t['id']}/frame", json={"time": 999}).json()
        assert late["id"] == fl["id"]          # 超出结尾退回最后一帧，同内容复用
        # 未归类 / 全部；带 entity_id 截的帧直接放进那个设定，就不算未归类了
        unf = c.get(f"/api/v1/assets?project_id={p['id']}&unfiled=true").json()
        assert {f1["id"], fl["id"]} <= {x["id"] for x in unf} and t["output"]["id"] not in {x["id"] for x in unf}
        ent = c.post("/api/v1/entities", json={"kind": "character", "name": "阿甲", "project_id": p["id"]}).json()
        f2 = c.post(f"/api/v1/takes/{t['id']}/frame", json={"time": 2.0, "entity_id": ent["id"]}).json()
        ent2 = [e for e in c.get(f"/api/v1/entities?project_id={p['id']}").json() if e["id"] == ent["id"]][0]
        assert [i["asset"]["id"] for i in ent2["images"]] == [f2["id"]]
        assert f2["id"] not in {x["id"] for x in c.get(f"/api/v1/assets?project_id={p['id']}&unfiled=true").json()}
        summ = c.get(f"/api/v1/library/summary?project_id={p['id']}").json()
        assert summ["all"] == sum(summ["assets"].values()) and summ["unfiled"] == len(unf)
        detail = c.get(f"/api/v1/assets/{f1['id']}/detail").json()
        assert [(x["asset"]["id"], x["role"]) for x in detail["inputs"]] == [(t["output"]["id"], "frame")]
        sel = c.post(f"/api/v1/shots/{shot['id']}/select", json={"take_id": t["id"]}).json()
        sh0 = c.get(f"/api/v1/projects/{p['id']}/scenes").json()[0]["shots"][0]
        assert (sh0["selected_trim_in"], sh0["selected_trim_out"]) == (1.0, None) and sh0["selected_duration"]
        assert sel["selected_take_id"] == t["id"] and sel["status"] == "selected"
        projects = c.get("/api/v1/projects").json()
        assert projects[0]["shot_count"] == 1 and projects[0]["selected_count"] == 1
        assert projects[0]["cover_url"]
        # 新建镜头插在某个镜头后面，编号接着它
        s2 = c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "第二个"}).json()
        mid = c.post(f"/api/v1/projects/{p['id']}/shots", json={"after_id": shot["id"]}).json()
        mid2 = c.post(f"/api/v1/projects/{p['id']}/shots", json={"after_id": mid["id"]}).json()
        assert (mid["code"], mid2["code"]) == ("S01-2", "S01-3")
        order = [x["code"] for x in c.get(f"/api/v1/projects/{p['id']}/scenes").json()[0]["shots"]]
        assert order == ["S01", "S01-2", "S01-3", s2["code"]]
        # 粗剪导出：入点 1 秒起的那段 + 后面 3 个没选用的镜头各放 3 秒黑场 → 一个 mp4 进素材库
        ex = c.post(f"/api/v1/projects/{p['id']}/export", json={"gaps": "hold"})
        assert ex.status_code == 202, ex.text
        jid = ex.json()["job"]["id"]
        for _ in range(300):
            st = c.get(f"/api/v1/exports/{jid}").json()
            if st["job"]["status"] != "running":
                break
            asyncio.run(asyncio.sleep(0.1))
        assert st["job"]["status"] == "done", st
        out = st["asset"]
        assert out["kind"] == "video" and out["source"] == "export" and "_粗剪_" in out["name"]
        assert abs(out["duration"] - (sh0["selected_duration"] - 1.0 + 3 * 3.0)) < 0.3, out["duration"]
        assert c.get(out["url"]).status_code == 200

        # 生成方式、尾帧提示词
        p2 = c.post("/api/v1/projects", json={"name": "生成方式"}).json()
        sid = c.post(f"/api/v1/projects/{p2['id']}/shots", json={"description": "x"}).json()["id"]
        up = c.patch(f"/api/v1/shots/{sid}", json={"generation": {"mode": "参考生视频"}, "end_image_prompt": ""}).json()
        assert up["generation"]["mode"] == "reference" and up["end_image_prompt"] is None
        assert c.patch(f"/api/v1/shots/{sid}", json={"generation": {"mode": "magic"}}).status_code == 400
    get_settings.cache_clear()


def test_connections_api(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        cfgs = c.get("/api/v1/provider-configs").json()
        assert [x["id"] for x in cfgs] == ["mock"]          # 从 config.toml 导入了一次

        k = c.post("/api/v1/credentials", json={"name": "我的 aigate", "secret": "Bearer sk-test-123456789"}).json()
        assert k["hint"] == "6789" and "secret" not in k
        assert c.get("/api/v1/credentials").json()[0]["hint"] == "6789"

        bad = c.post("/api/v1/provider-configs", json={"adapter": "aigate_studio", "name": "x", "settings": {}})
        assert bad.status_code == 400                     # 没选密钥

        m = c.post("/api/v1/provider-configs", json={"adapter": "mock", "name": "第二个 Mock", "settings": {"delay": 1}}).json()
        assert m["id"].startswith("mock_") and m["capabilities"]
        assert len(c.get("/api/v1/providers").json()) == 2

        off = c.patch(f"/api/v1/provider-configs/{m['id']}", json={"enabled": False}).json()
        assert off["enabled"] is False and off["capabilities"] is None
        assert len(c.get("/api/v1/providers").json()) == 1
        assert c.post(f"/api/v1/provider-configs/{m['id']}/test").json()["ok"] is False

        assert c.delete(f"/api/v1/provider-configs/{m['id']}").status_code == 204
        assert c.delete(f"/api/v1/credentials/{k['id']}").status_code == 204
    get_settings.cache_clear()


def test_library_api(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        p = c.post("/api/v1/projects", json={"name": "素材库测试"}).json()
        shot = c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "x", "duration": 4}).json()
        img = c.post("/api/v1/assets", files={"file": ("博士正面.png", b"\x89PNG fake", "image/png")},
                     data={"project_id": p["id"]}).json()
        e = c.post("/api/v1/entities", json={"kind": "character", "name": "博士", "project_id": p["id"]}).json()
        assert e["image_prompt"] is None
        e = c.patch(f"/api/v1/entities/{e['id']}", json={"image_prompt": "角色设定图，三视图"}).json()
        assert e["image_prompt"] == "角色设定图，三视图"
        e = c.put(f"/api/v1/entities/{e['id']}/images", json={"images": [{"asset_id": img["id"], "role": "front"}]}).json()
        assert e["version"] == 2 and e["images"][0]["role"] == "front" and e["cover_url"]

        inp = c.put(f"/api/v1/shots/{shot['id']}/inputs",
                    json={"slots": {"reference": [f"entity:{e['id']}", f"asset:{img['id']}"]}}).json()
        assert [x["type"] for x in inp["reference"]] == ["entity", "asset"]

        summary = c.get(f"/api/v1/library/summary?project_id={p['id']}").json()
        assert summary["entities"]["character"] == 1 and summary["assets"]["image"] == 1

        d = c.get(f"/api/v1/assets/{img['id']}/detail").json()
        assert d["entities"][0]["name"] == "博士" and d["referenced_in"][0]["shot_code"].endswith(shot["code"])

        g = c.patch(f"/api/v1/entities/{e['id']}", json={"move_scope": True, "project_id": None}).json()
        assert g["project_id"] is None
        assert c.delete(f"/api/v1/assets/{img['id']}").status_code == 204
        assert c.get(f"/api/v1/shots/{shot['id']}/inputs").json()["reference"][0]["images"] == []
        assert c.delete(f"/api/v1/entities/{e['id']}").status_code == 204
    get_settings.cache_clear()


def test_edit_shot_needs(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        p = c.post("/api/v1/projects", json={"name": "需求编辑"}).json()
        shot = c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "x", "duration": 4}).json()
        loc = c.post("/api/v1/entities", json={"kind": "location", "name": "旧木桌", "project_id": p["id"]}).json()
        assert c.get(f"/api/v1/shots/{shot['id']}/needs").json() == []

        r = c.patch(f"/api/v1/shots/{shot['id']}", json={"props": ["泛黄合同"], "characters": ["博士"]})
        assert r.status_code == 200
        assert {(n["kind"], n["name"]) for n in c.get(f"/api/v1/shots/{shot['id']}/needs").json()} == {
            ("prop", "泛黄合同"), ("character", "博士")}

        assert c.patch(f"/api/v1/scenes/{shot['scene_id']}", json={"location_entity_id": loc["id"]}).status_code == 200
        needs = c.get(f"/api/v1/shots/{shot['id']}/needs").json()
        assert ("location", "旧木桌") in {(n["kind"], n["name"]) for n in needs}
        # 设定面板里「用到它的镜头」：场地按场、角色按名字
        used = c.get(f"/api/v1/entities/{loc['id']}/shots").json()
        assert [(u["code"], u["named"], u["in_refs"]) for u in used] == [(f"1/{shot['code']}", True, False)]
        hero = c.post("/api/v1/entities", json={"kind": "character", "name": "博士", "project_id": p["id"]}).json()
        assert [u["shot_id"] for u in c.get(f"/api/v1/entities/{hero['id']}/shots").json()] == [shot["id"]]
        # 卡片上的「N 个镜头」跟列表一致：参考里也放了它，同一个镜头不重复算
        c.put(f"/api/v1/shots/{shot['id']}/inputs", json={"step_kind": "video", "slots": {"reference": [f"entity:{hero['id']}"]}})
        assert c.get(f"/api/v1/entities/{hero['id']}").json()["shot_count"] == 1
        assert c.get(f"/api/v1/entities/{loc['id']}").json()["shot_count"] == 1
        assert c.patch(f"/api/v1/scenes/{shot['scene_id']}", json={"location_entity_id": "nope"}).status_code == 404

        c.patch(f"/api/v1/shots/{shot['id']}", json={"props": []})
        assert c.patch(f"/api/v1/scenes/{shot['scene_id']}", json={"location_entity_id": None}).status_code == 200
        assert {(n["kind"], n["name"]) for n in c.get(f"/api/v1/shots/{shot['id']}/needs").json()} == {("character", "博士")}
    get_settings.cache_clear()


def test_project_trash_and_purge(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        p = c.post("/api/v1/projects", json={"name": "要删的"}).json()
        c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "x"})
        c.post("/api/v1/assets", files={"file": ("a.png", b"\x89PNG purge", "image/png")}, data={"project_id": p["id"]})
        c.post("/api/v1/entities", json={"kind": "character", "name": "甲", "project_id": p["id"]})
        assert c.delete(f"/api/v1/projects/{p['id']}/purge").status_code == 400      # 要先移到最近删除
        # 老数据库里删掉的剪辑台留下的表还挂着项目，也要能删干净
        from sqlalchemy import text

        async def legacy(sql_list):
            async with app.state.fb.sessionmaker() as sess:
                out = [(await sess.execute(text(q), {"pid": p["id"]})) for q in sql_list]
                await sess.commit()
                return out

        c.portal.call(legacy, [
            "CREATE TABLE edit_cuts (id VARCHAR(36) PRIMARY KEY, project_id VARCHAR(36) REFERENCES projects(id))",
            "CREATE TABLE edit_versions (id VARCHAR(36) PRIMARY KEY, edit_id VARCHAR(36) REFERENCES edit_cuts(id))",
            "INSERT INTO edit_cuts VALUES ('cut1', :pid)",
            "INSERT INTO edit_versions VALUES ('v1', 'cut1')",
        ])
        assert c.delete(f"/api/v1/projects/{p['id']}").status_code == 204
        assert [x["id"] for x in c.get("/api/v1/projects/trash/list").json()] == [p["id"]]
        assert c.get("/api/v1/entities?scope=project").json() == []
        r = c.delete(f"/api/v1/projects/{p['id']}/purge").json()
        assert r["shots"] == 1 and r["entities"] == 1 and r["assets"] == 1 and r["files_removed"] >= 1
        async def count():
            async with app.state.fb.sessionmaker() as sess:
                return (await sess.execute(text("SELECT (SELECT count(*) FROM edit_cuts) + (SELECT count(*) FROM edit_versions)"))).scalar()

        assert c.portal.call(count) == 0
        assert c.get("/api/v1/projects/trash/list").json() == []
    get_settings.cache_clear()


def test_manage_scenes_and_shots(tmp_path, monkeypatch):
    """手动管理：新建 / 编辑 / 排序 / 删除场次和镜头。"""
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        pid = c.post("/api/v1/projects", json={"name": "手动"}).json()["id"]
        a = c.post(f"/api/v1/projects/{pid}/scenes", json={"heading": "街头"}).json()
        b = c.post(f"/api/v1/projects/{pid}/scenes", json={}).json()
        assert (a["code"], b["code"]) == ("1", "2")
        r = c.patch(f"/api/v1/scenes/{b['id']}", json={"code": "2A", "heading": "茶馆", "time": "夜", "interior": True})
        assert r.status_code == 200 and r.json()["heading"] == "茶馆" and r.json()["interior"] is True
        assert c.patch(f"/api/v1/scenes/{b['id']}", json={"code": " "}).status_code == 400

        def shot(scene, desc, **kw):
            return c.post(f"/api/v1/projects/{pid}/shots", json={"scene_id": scene, "description": desc, **kw}).json()

        s1, s2, s3 = shot(a["id"], "一"), shot(a["id"], "二"), shot(a["id"], "三", props=["锅"], start_state="站着")
        assert [s1["code"], s2["code"], s3["code"]] == ["S01", "S02", "S03"]
        assert s3["props"] == ["锅"] and s3["start_state"] == "站着"

        def codes():
            return [(sc["code"], [x["description"] for x in sc["shots"]])
                    for sc in c.get(f"/api/v1/projects/{pid}/scenes").json()]

        # 空的场也列出来
        assert codes() == [("1", ["一", "二", "三"]), ("2A", [])]
        # 场内排序、跨场移动
        assert c.post(f"/api/v1/shots/{s3['id']}/move", json={"index": 0}).status_code == 200
        assert codes()[0] == ("1", ["三", "一", "二"])
        c.post(f"/api/v1/shots/{s1['id']}/move", json={"scene_id": b["id"], "index": 99})
        assert codes() == [("1", ["三", "二"]), ("2A", ["一"])]
        orders = [x["order"] for x in c.get(f"/api/v1/projects/{pid}/scenes").json()[0]["shots"]]
        assert orders == [0, 1]
        # 场次排序
        c.post(f"/api/v1/scenes/{b['id']}/move", json={"index": 0})
        assert [x[0] for x in codes()] == ["2A", "1"]
        # 删掉之后再新建，编号不重复
        s4 = shot(a["id"], "四")
        assert s4["code"] == "S04"

        # 复用了被删镜头的，引用断开
        c.patch(f"/api/v1/shots/{s4['id']}", json={"reuse_of": s2["id"]})
        r = c.delete(f"/api/v1/shots/{s2['id']}")
        assert r.status_code == 200 and r.json()["shots"] == 1
        assert c.get(f"/api/v1/shots/{s4['id']}").json()["reuse_of"] is None
        assert c.get(f"/api/v1/shots/{s2['id']}").status_code == 404
        assert [x["order"] for x in c.get(f"/api/v1/projects/{pid}/scenes").json()[1]["shots"]] == [0, 1]

        # 有 Take 的镜头也能删；整场删
        up = c.post(f"/api/v1/shots/{s1['id']}/takes/upload", files={"file": ("a.png", b"\x89PNG take", "image/png")})
        assert up.status_code == 201, up.text
        r = c.delete(f"/api/v1/scenes/{b['id']}")
        assert r.status_code == 200 and r.json() == {"shots": 1, "takes": 1}
        assert [x[0] for x in codes()] == ["1"]
        assert c.get(f"/api/v1/projects/{pid}/scenes").json()[0]["order"] == 0
        assert c.delete(f"/api/v1/scenes/{b['id']}").status_code == 404
    get_settings.cache_clear()


def test_names_unique_and_backfill(tmp_path):
    """同项目里重名加 _2；老的 T1.mp4 启动时改成带镜头号的名字，用户改过的不动。"""
    from app.config import load_settings
    from app.db.models import Asset, Project, Scene, Shot, Take
    from app.domain.naming import backfill_generated_names, take_label, unique_name
    from app.state import build_state

    async def run():
        state = await build_state(load_settings(write_config(tmp_path)))
        async with state.sessionmaker() as s:
            p = Project(name="命名")
            s.add(p)
            await s.flush()
            scs = [Scene(project_id=p.id, code=c) for c in ("0-1", "0-2")]
            s.add_all(scs)
            await s.flush()
            shots = [Shot(scene_id=sc.id, code="S01") for sc in scs]
            s.add_all(shots)
            await s.flush()
            takes = [Take(shot_id=sh.id, number=1, provider="mock") for sh in shots] +                     [Take(shot_id=shots[0].id, number=2, provider="mock")]
            s.add_all(takes)
            await s.flush()

            def asset(name):
                a = Asset(project_id=p.id, hash=name, storage_key=f"blobs/{name}.mp4", kind="video", mime="video/mp4",
                          source="generated", name=name)
                s.add(a)
                return a

            olds = [asset("T1.mp4"), asset("T1.mp4"), asset("我的成片.mp4")]
            await s.flush()
            for t, a in zip(takes, olds):
                t.output_asset_id = a.id
            await s.flush()
            assert await take_label(s, takes[0]) == "0-1-S01_T1"
            assert await backfill_generated_names(s) == 2
            assert [a.name for a in olds] == ["0-1-S01_T1.mp4", "0-2-S01_T1.mp4", "我的成片.mp4"]
            assert await unique_name(s, p.id, "0-1-S01_T1.mp4") == "0-1-S01_T1_2.mp4"
            assert await unique_name(s, p.id, "0-1-S01_T2.mp4") == "0-1-S01_T2.mp4"
            assert await backfill_generated_names(s) == 0     # 再跑一次什么都不改
        await state.engine.dispose()

    asyncio.run(run())
