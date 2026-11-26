"""生图：百炼适配器的请求拼装 / 结果解析，以及 Mock 走一遍「生图任务 → 入库」。"""
import asyncio
import json
import shutil
from pathlib import Path

import httpx
import pytest

from app.providers.bailian_image import BailianImageProvider, size_for
from app.providers.base import GenRequest, ProviderError, ResolvedInput, State


def test_size_for():
    assert size_for("1:1", 1328 * 1328) == "1328*1328"
    w, h = (int(x) for x in size_for("16:9", 1328 * 1328).split("*"))
    assert w % 16 == 0 and h % 16 == 0 and abs(w / h - 16 / 9) < 0.02
    assert size_for(None, 1000) is None
    # 夹在 2048² 以内
    w, h = (int(x) for x in size_for("1:1", 4096 * 4096).split("*"))
    assert w * h <= 2048 * 2048


def _patch_httpx(monkeypatch, handler):
    real = httpx.AsyncClient

    def make(*a, **kw):
        kw["transport"] = httpx.MockTransport(handler)
        return real(*a, **kw)

    monkeypatch.setattr(httpx, "AsyncClient", make)


def test_qwen_async_flow(monkeypatch, tmp_path):
    img = tmp_path / "ref.png"
    img.write_bytes(b"\x89PNGxx")
    seen = {}

    def handler(req: httpx.Request):
        if req.method == "POST":
            seen["headers"] = dict(req.headers)
            seen["body"] = json.loads(req.content)
            seen["path"] = req.url.path
            return httpx.Response(200, json={"output": {"task_id": "t1", "task_status": "PENDING"}})
        return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED", "choices": [
            {"message": {"content": [{"image": "https://x.oss/a.png?Expires=1", "type": "image"}]}}]}})

    _patch_httpx(monkeypatch, handler)
    p = BailianImageProvider("q", token="sk-1", model="qwen-image-3.0")
    req = GenRequest(step_kind="keyframe", prompt="图1 里的人站在雨中", negative="模糊", aspect="16:9", seed=7,
                     slots={"reference": [ResolvedInput(path=img, mime="image/png", name="ref.png")]})

    async def run():
        tid = await p.submit(req)
        assert tid == "t1"
        assert (await p.status(tid)).state == State.done
        return await p.fetch(tid)

    files = asyncio.run(run())
    assert seen["path"].endswith("/image-generation/generation")
    assert seen["headers"]["x-dashscope-async"] == "enable"
    content = seen["body"]["input"]["messages"][0]["content"]
    assert content[0]["image"].startswith("data:image/png;base64,") and content[-1] == {"text": "图1 里的人站在雨中"}
    params = seen["body"]["parameters"]
    assert params["negative_prompt"] == "模糊" and params["seed"] == 7 and params["prompt_extend"] is False
    assert files[0].url.startswith("https://x.oss/a.png") and files[0].filename == "1.png"


def test_zimage_sync_and_errors(monkeypatch):
    def handler(req: httpx.Request):
        body = json.loads(req.content)
        assert req.url.path.endswith("/multimodal-generation/generation")
        assert "n" not in body["parameters"] and "x-dashscope-async" not in req.headers
        if body["input"]["messages"][0]["content"][0]["text"] == "bad":
            return httpx.Response(400, json={"code": "DataInspectionFailed", "message": "no"})
        return httpx.Response(200, json={"output": {"choices": [{"message": {"content": [{"image": "https://x/b.png"}]}}]}})

    _patch_httpx(monkeypatch, handler)
    p = BailianImageProvider("z", token="sk-1", model="z-image-turbo")
    assert p.capabilities().slots == {}

    async def run():
        tid = await p.submit(GenRequest(step_kind="keyframe", prompt="猫", aspect="9:16"))
        assert (await p.status(tid)).state == State.done
        assert [f.url for f in await p.fetch(tid)] == ["https://x/b.png"]
        with pytest.raises(ProviderError) as e:
            await p.submit(GenRequest(step_kind="keyframe", prompt="bad"))
        assert "审核" in str(e.value) and not e.value.retryable
        # 重启后内存里的结果没了：明确失败，不卡住
        assert (await p.status("sync:gone")).state == State.failed

    asyncio.run(run())


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")
def test_image_job_with_mock(tmp_path):
    from sqlalchemy import select

    from app.config import load_settings
    from app.db.models import Entity, Job, Lineage, Project
    from app.domain.assets import ingest_file
    from app.domain.generation import GenerationError
    from app.domain.imagegen import enqueue_images
    from app.state import build_state
    from tests.test_e2e import write_config

    async def run():
        state = await build_state(load_settings(write_config(tmp_path)))
        async with state.sessionmaker() as s:
            p = Project(name="测试")
            s.add(p)
            await s.flush()
            e = Entity(project_id=p.id, kind="character", name="博士")
            s.add(e)
            ref = tmp_path / "r.png"
            ref.write_bytes(b"\x89PNG fake")
            a = await ingest_file(s, state.storage, ref, project_id=p.id)
            await s.flush()
            jobs = await enqueue_images(s, state.registry, provider_id="mock", prompt="@[r] 换个姿势", project_id=p.id,
                                        refs=[f"asset:{a.id}"], target={"type": "entity", "entity_id": e.id},
                                        count=2, aspect="1:1", seed=3)
            with pytest.raises(GenerationError):
                await enqueue_images(s, state.registry, provider_id="mock", prompt=" ", project_id=p.id)
            await s.commit()
            ids, ref_id = [j.id for j in jobs], a.id
            assert jobs[0].payload["params"]["prompt"] == "图1 换个姿势"
            assert jobs[0].payload["target_key"] == f"entity:{e.id}"

        await state.worker.run_until_idle(timeout=60)

        async with state.sessionmaker() as s:
            from app.db.models import Asset

            jobs = [await s.get(Job, i) for i in ids]
            assert [j.status for j in jobs] == ["done", "done"]
            outs = [await s.get(Asset, j.payload["output_asset_ids"][0]) for j in jobs]
            assert all(o.kind == "image" and o.source == "generated" for o in outs)
            assert sorted(o.name for o in outs) == ["博士_设定图_1.png", "博士_设定图_2.png"]
            lin = (await s.execute(select(Lineage).where(Lineage.child_asset_id == outs[0].id))).scalars().all()
            assert [l.parent_asset_id for l in lin] == [ref_id]
        await state.engine.dispose()

    asyncio.run(run())


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")
def test_fill_entities_auto_attach(tmp_path):
    from sqlalchemy import select

    from app.config import load_settings
    from app.db.models import Entity, EntityAsset, Project
    from app.domain.imagegen import fill_entities
    from app.state import build_state
    from tests.test_e2e import write_config

    async def run():
        state = await build_state(load_settings(write_config(tmp_path)))
        async with state.sessionmaker() as s:
            p = Project(name="测试")
            s.add(p)
            await s.flush()
            a = Entity(project_id=p.id, kind="character", name="博士", image_prompt="角色版，三视图")
            d = Entity(project_id=p.id, kind="prop", name="打字机", image_prompt="道具图，1976 年的米色打字机")
            b = Entity(project_id=p.id, kind="prop", name="只有说明", description="1976 年的米色打字机")
            c = Entity(project_id=p.id, kind="prop", name="空的")
            s.add_all([a, d, b, c])
            await s.flush()
            jobs, skipped = await fill_entities(s, state.registry, provider_id="mock", project_id=p.id,
                                                entity_ids=[a.id, d.id, b.id, c.id])
            # 只有说明、没写设定图提示词的不生成
            assert len(jobs) == 2 and [(x["name"], x["reason"]) for x in skipped] == [("只有说明", "没写设定图提示词"), ("空的", "没写设定图提示词")]
            assert jobs[1].payload["params"]["aspect"] == "1:1"
            # 再点一次：在跑的不会重复提交
            again, skipped2 = await fill_entities(s, state.registry, provider_id="mock", project_id=p.id, entity_ids=[a.id])
            assert not again and skipped2[0]["reason"] == "正在生成"
            await s.commit()
            ids = (a.id, d.id)

        await state.worker.run_until_idle(timeout=60)

        async with state.sessionmaker() as s:
            for eid in ids:
                rows = (await s.execute(select(EntityAsset).where(EntityAsset.entity_id == eid))).scalars().all()
                assert [r.role for r in rows] == ["main"]
                assert (await s.get(Entity, eid)).version == 2
        await state.engine.dispose()

    asyncio.run(run())


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="需要 ffmpeg")
def test_fill_shots_auto_attach(tmp_path):
    from sqlalchemy import select

    from app.config import load_settings
    from app.db.models import Project, Scene, Shot, ShotInput
    from app.domain.imagegen import fill_shots
    from app.state import build_state
    from tests.test_e2e import write_config

    async def run():
        state = await build_state(load_settings(write_config(tmp_path)))
        async with state.sessionmaker() as s:
            p = Project(name="测试", aspect="9:16")
            s.add(p)
            await s.flush()
            sc = Scene(project_id=p.id, code="1")
            s.add(sc)
            await s.flush()
            a = Shot(scene_id=sc.id, code="S03", description="颜色晕开", image_prompt="低饱和的颜色缓慢流动")
            b = Shot(scene_id=sc.id, code="S04", description="白字黑底")
            s.add_all([a, b])
            await s.flush()
            jobs, skipped = await fill_shots(s, state.registry, provider_id="mock", shot_ids=[a.id, b.id])
            assert len(jobs) == 1 and skipped[0]["reason"] == "没写画面提示词"
            assert jobs[0].payload["params"]["aspect"] == "9:16"
            await s.commit()
            sid = a.id

        await state.worker.run_until_idle(timeout=60)

        async with state.sessionmaker() as s:
            rows = (await s.execute(select(ShotInput).where(ShotInput.shot_id == sid))).scalars().all()
            assert [(r.slot, r.step_kind) for r in rows] == [("reference", "video")]
            jobs, skipped = await fill_shots(s, state.registry, provider_id="mock", shot_ids=[sid])
            assert not jobs and skipped[0]["reason"] == "已经有参考"
        await state.engine.dispose()

    asyncio.run(run())
