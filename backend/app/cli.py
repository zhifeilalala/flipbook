"""命令行：不开界面也能跑通「提交 → 轮询 → 下载 → 入库」。

  python -m app.cli providers
  python -m app.cli gen --provider mock --prompt "a beetle chewing a leaf" --count 2
  python -m app.cli gen --provider minimax_local --prompt "..." --first-frame D:/ref/k2.png
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

from sqlalchemy import select

from app.config import load_settings
from app.db.models import Asset, Project, Scene, Shot, Take
from app.domain.assets import ingest_file
from app.domain.generation import GenerationError, enqueue_generation
from app.state import build_state


async def cmd_providers(args) -> int:
    state = await build_state(load_settings(args.config))
    try:
        for p in state.registry:
            h = await p.health()
            caps = p.capabilities()
            mark = "✓" if h.ok else "✗"
            print(f"{mark} {p.id:<18} {p.name}  —  {h.message}")
            print(f"    步骤 {sorted(caps.step_kinds)}  槽位 {caps.slots}  并发 {caps.max_parallel}")
        for pid, err in state.registry.errors.items():
            print(f"✗ {pid:<18} 加载失败：{err}")
    finally:
        await state.engine.dispose()
    return 0


async def cmd_gen(args) -> int:
    state = await build_state(load_settings(args.config))
    try:
        async with state.sessionmaker() as s:
            project = (await s.execute(select(Project).where(Project.name == args.project))).scalars().first()
            if project is None:
                project = Project(name=args.project, aspect=args.aspect)
                s.add(project)
                await s.flush()
            scene = (await s.execute(select(Scene).where(Scene.project_id == project.id))).scalars().first()
            if scene is None:
                scene = Scene(project_id=project.id, code="1")
                s.add(scene)
                await s.flush()
            shot = Shot(scene_id=scene.id, code="CLI", description=args.prompt, prompt=args.prompt,
                        duration=args.duration)
            s.add(shot)
            await s.flush()

            slots: dict[str, list[str]] = {}
            for slot, paths in (("first_frame", args.first_frame), ("last_frame", args.last_frame),
                                ("character", args.character)):
                for p in paths or []:
                    a = await ingest_file(s, state.storage, Path(p), project_id=project.id)
                    slots.setdefault(slot, []).append(a.id)
            try:
                takes = await enqueue_generation(
                    s, state.registry, shot, provider_id=args.provider, count=args.count,
                    duration=args.duration, aspect=args.aspect, seed=args.seed, slots=slots,
                )
            except GenerationError as e:
                print(f"无法生成：{e}", file=sys.stderr)
                return 2
            await s.commit()
            take_ids = [t.id for t in takes]

        print(f"已提交 {len(take_ids)} 条到 {args.provider}，等待结果……")
        q = state.bus.subscribe()

        async def show_progress():
            while True:
                e = await q.get()
                pct = f"{(e.get('progress') or 0) * 100:.0f}%" if e.get("progress") is not None else ""
                err = (e.get("error") or {}).get("message") or ""
                print(f"  {e['type']:<13} {e.get('status', ''):<9} {pct:>5} {err}")

        printer = asyncio.create_task(show_progress())
        try:
            await state.worker.run_until_idle(timeout=args.timeout)
        finally:
            printer.cancel()

        async with state.sessionmaker() as s:
            for tid in take_ids:
                t = await s.get(Take, tid)
                if t.output_asset_id:
                    a = await s.get(Asset, t.output_asset_id)
                    print(f"T{t.number} 完成：{state.storage.local_path(a.storage_key)}  seed={t.seed}")
                else:
                    print(f"T{t.number} {t.status}")
        return 0
    finally:
        await state.engine.dispose()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.cli", description="Flipbook 命令行")
    ap.add_argument("--config", help="配置文件路径，默认 backend/config.toml")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("providers", help="列出模型及连接状态")

    g = sub.add_parser("gen", help="生成一条或几条 Take")
    g.add_argument("--provider", required=True)
    g.add_argument("--prompt", required=True)
    g.add_argument("--count", type=int, default=1)
    g.add_argument("--duration", type=float, default=4)
    g.add_argument("--aspect", default="16:9")
    g.add_argument("--seed", type=int)
    g.add_argument("--first-frame", action="append", help="首帧图片路径")
    g.add_argument("--last-frame", action="append", help="尾帧图片路径")
    g.add_argument("--character", action="append", help="角色参考图路径，可多次")
    g.add_argument("--project", default="命令行测试")
    g.add_argument("--timeout", type=float, default=1800)

    args = ap.parse_args(argv)
    return asyncio.run({"providers": cmd_providers, "gen": cmd_gen}[args.cmd](args))


if __name__ == "__main__":
    raise SystemExit(main())
