"""把各个部件装配在一起。API 和命令行共用。"""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.session import init_db, make_engine, make_sessionmaker
from app.jobs.events import EventBus
from app.jobs.worker import Worker
from app.providers.registry import ProviderRegistry, seed_from_config
from app.storage import Storage, make_storage


@dataclass
class AppState:
    settings: Settings
    engine: AsyncEngine
    sessionmaker: async_sessionmaker[AsyncSession]
    storage: Storage
    registry: ProviderRegistry
    bus: EventBus
    worker: Worker


async def build_state(settings: Settings) -> AppState:
    engine = make_engine(settings.database_url)
    await init_db(engine)
    sm = make_sessionmaker(engine)
    storage = make_storage(settings)
    await seed_from_config(sm, settings)
    registry = ProviderRegistry(settings)
    await registry.reload(sm)
    bus = EventBus()
    worker = Worker(sm, storage, registry, bus, settings)
    return AppState(settings, engine, sm, storage, registry, bus, worker)
