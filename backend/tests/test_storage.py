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
