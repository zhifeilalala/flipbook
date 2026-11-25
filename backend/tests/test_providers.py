import asyncio
import shutil
import time

import pytest

from app.jobs.download import download
from app.providers.base import GenRequest, ProviderError, RemoteFile, State
from app.providers.comfy_aigate import extract_task_id, parse_status, pick_instance, unwrap_body
from app.providers.comfy_local import collect_outputs, parse_history_status, parse_queue_status
from app.providers.mock import MockProvider


# ---------- ComfyUI 本地 ----------

def test_history_success_and_outputs():
    entry = {
        "status": {"status_str": "success", "completed": True, "messages": []},
        "outputs": {
            "40": {"gifs": [{"filename": "v_00001.mp4", "subfolder": "", "type": "output"}]},
            "41": {"images": [{"filename": "prev.png", "subfolder": "", "type": "temp"}]},
            "50": {"images": [{"filename": "k.png", "subfolder": "sub", "type": "output"}], "animated": [False]},
        },
    }
    assert parse_history_status(entry).state == State.done
    files = collect_outputs(entry)
    assert [f["filename"] for f in files] == ["v_00001.mp4", "k.png"]  # temp 预览被排除
    assert [f["filename"] for f in collect_outputs(entry, {"40"})] == ["v_00001.mp4"]


def test_history_error_message():
    entry = {"status": {"status_str": "error", "completed": False, "messages": [
        ["execution_start", {}],
        ["execution_error", {"node_type": "KSampler", "exception_message": "CUDA out of memory"}],
    ]}}
    st = parse_history_status(entry)
    assert st.state == State.failed and "CUDA out of memory" in st.message


def test_queue_status():
    q = {"queue_running": [[5, "a", {}]], "queue_pending": [[6, "b", {}], [7, "c", {}]]}
    assert parse_queue_status(q, "a").state == State.running
    st = parse_queue_status(q, "c")
    assert st.state == State.queued and "第 2 位" in st.message
    assert parse_queue_status(q, "zzz").state == State.failed


# ---------- aigate ----------

def test_aigate_unwrap():
    assert unwrap_body({"code": 200, "msg": "ok", "data": {"x": 1}, "ok": True}) == {"x": 1}
    assert unwrap_body({"code": 0, "data": [1]}) == [1]
    with pytest.raises(ProviderError):
        unwrap_body({"code": 500, "msg": "token 无效", "ok": False})


def test_aigate_instances():
    inst = [{"instanceId": "i1", "instanceStatus": 1}, {"instanceId": "i2", "instanceStatus": 2, "comfyuiHost": "h"}]
    assert pick_instance(inst)["instanceId"] == "i2"
    assert pick_instance(inst, "i2")["comfyuiHost"] == "h"
    with pytest.raises(ProviderError):
        pick_instance(inst, "i1")
    with pytest.raises(ProviderError):
        pick_instance([{"instanceId": "i1", "instanceStatus": 0}])


def test_aigate_task_id_and_status():
    assert extract_task_id("t1") == "t1"
    assert extract_task_id(123) == "123"
    assert extract_task_id({"taskId": "abc"}) == "abc"
    with pytest.raises(ProviderError):
        extract_task_id({})
    assert parse_status({"status": 0}).state == State.queued
    assert parse_status({"status": 1}).state == State.running
    assert parse_status({"status": 2}).state == State.done
    assert parse_status({"status": 3}).state == State.canceled
    assert parse_status({"status": 5}).state == State.failed


# ---------- Mock ----------

def test_mock_lifecycle(tmp_path):
    p = MockProvider("mock", delay=0.4, work_dir=tmp_path)

    async def run():
        eid = await p.submit(GenRequest(prompt="x", duration=1, aspect="9:16"))
        assert (await p.status(eid)).state in (State.queued, State.running)
        await asyncio.sleep(0.5)
        assert (await p.status(eid)).state == State.done
        if shutil.which("ffmpeg"):
            files = await p.fetch(eid)
            assert files[0].url.startswith("file://") and files[0].filename.endswith(".mp4")
            local = await download(files[0], tmp_path / "dl")
            assert local.stat().st_size > 1000
        eid2 = await p.submit(GenRequest(step_kind="keyframe"))
        await p.cancel(eid2)
        assert (await p.status(eid2)).state == State.canceled

    asyncio.run(run())


def test_mock_survives_restart():
    # external_id 自带创建时间，新实例也能判断状态
    old = f"{int((time.time() - 100) * 1000)}_video_4_16x9_abcd1234"
    assert asyncio.run(MockProvider("m", delay=1).status(old)).state == State.done


def test_download_file_url(tmp_path):
    src = tmp_path / "中文 名.txt"
    src.write_text("hello", encoding="utf-8")
    out = asyncio.run(download(RemoteFile(url=src.resolve().as_uri(), filename=src.name), tmp_path / "out"))
    assert out.read_text(encoding="utf-8") == "hello"
