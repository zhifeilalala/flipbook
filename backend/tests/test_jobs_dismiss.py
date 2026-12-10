"""首页生成队列：失败的任务可以清掉；镜头已经选用了成片的，失败记录自动不显示。"""
import pytest


def test_dismiss_failed_jobs(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from tests.test_e2e import write_config

    monkeypatch.setenv("FLIPBOOK_CONFIG", str(write_config(tmp_path)))
    from app.config import get_settings

    get_settings.cache_clear()
    from fastapi.testclient import TestClient

    from app.db.models import Job, Shot, Take
    from app.main import app

    with TestClient(app) as c:
        p = c.post("/api/v1/projects", json={"name": "队列"}).json()
        shot = c.post(f"/api/v1/projects/{p['id']}/shots", json={"description": "x"}).json()

        async def seed():
            async with app.state.fb.sessionmaker() as s:
                ids = []
                for i in range(3):
                    t = Take(shot_id=shot["id"], number=i + 1, provider="mock", status="failed")
                    s.add(t)
                    await s.flush()
                    j = Job(kind="generate", provider="mock", status="failed", payload={"take_id": t.id},
                            error={"message": "积分不足"})
                    s.add(j)
                    await s.flush()
                    ids.append((j.id, t.id))
                await s.commit()
                return ids

        ids = c.portal.call(seed)

        def queue():
            return [j["id"] for j in c.get("/api/v1/jobs", params={"status": "queued,running,failed"}).json()]

        assert len(queue()) == 3
        assert c.post(f"/api/v1/jobs/{ids[0][0]}/dismiss").status_code == 204
        assert ids[0][0] not in queue() and len(queue()) == 2
        # 重试会让它回到队列里
        assert c.post(f"/api/v1/jobs/{ids[0][0]}/retry").json()["status"] == "queued"
        assert ids[0][0] in queue()
        c.post(f"/api/v1/jobs/{ids[0][0]}/cancel")

        assert c.post("/api/v1/jobs/dismiss-failed").json()["dismissed"] == 2
        assert queue() == []

        # 没清掉的失败任务：镜头选用了成片以后也不再显示
        async def fail_again_and_select():
            async with app.state.fb.sessionmaker() as s:
                t = Take(shot_id=shot["id"], number=9, provider="mock", status="failed")
                s.add(t)
                await s.flush()
                s.add(Job(kind="generate", provider="mock", status="failed", payload={"take_id": t.id}))
                await s.commit()
            async with app.state.fb.sessionmaker() as s:
                sh = await s.get(Shot, shot["id"])
                sh.selected_take_id = ids[1][1]
                await s.commit()

        c.portal.call(fail_again_and_select)
        assert queue() == []
        assert c.post(f"/api/v1/jobs/{ids[1][0]}/dismiss").status_code == 204   # 已清掉的再清一次也没事
    get_settings.cache_clear()
