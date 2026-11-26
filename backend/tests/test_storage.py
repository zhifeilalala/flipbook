import asyncio

import pytest

from app.storage import LocalStorage, blob_key


def test_put_and_dedupe(tmp_path):
    st = LocalStorage(tmp_path / "root")
    src = tmp_path / "a.mp4"
    src.write_bytes(b"data")
    key = blob_key("ab" * 32, ".MP4")
    assert key == f"blobs/ab/ab/{'ab' * 32}.mp4"

    async def run():
        await st.put_file(key, src)
        assert await st.exists(key)
        assert src.exists()                      # 复制，不是移动
        src2 = tmp_path / "b.mp4"
        src2.write_bytes(b"data")
        await st.put_file(key, src2, move=True)  # 已存在：不覆盖，移走源文件
        assert not src2.exists()
        await st.delete(key)
        assert not await st.exists(key)

    asyncio.run(run())
    assert st.url(key) == f"/api/v1/files/{key}"


def test_rejects_path_traversal(tmp_path):
    st = LocalStorage(tmp_path / "root")
    with pytest.raises(ValueError):
        st.local_path("../../etc/passwd")


def test_put_file_waits_out_windows_file_lock(tmp_path, monkeypatch):
    """杀毒软件 / 索引服务短暂占着刚下载的文件（WinError 32）时，等一会儿重试，不要直接失败。"""
    import shutil

    from app.storage import local_fs

    monkeypatch.setattr(local_fs.time, "sleep", lambda _s: None)
    st = LocalStorage(tmp_path / "root")
    src = tmp_path / "in.bin"
    src.write_bytes(b"data")
    real_move, calls = shutil.move, {"n": 0}

    def flaky_move(a, b):
        calls["n"] += 1
        if calls["n"] < 4:
            raise PermissionError(32, "另一个程序正在使用此文件")
        return real_move(a, b)

    monkeypatch.setattr(local_fs.shutil, "move", flaky_move)
    asyncio.run(st.put_file("a/b.bin", src, move=True))
    assert calls["n"] == 4
    assert st.local_path("a/b.bin").read_bytes() == b"data"
