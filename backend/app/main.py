"""后端入口：uvicorn app.main:app"""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.api import assets, connections, jobs, library, projects, takes
from app.config import get_settings
from app.state import build_state

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    state = await build_state(get_settings())
    app.state.fb = state
    stop = asyncio.Event()
    worker_task = asyncio.create_task(state.worker.run(stop))
    try:
        yield
    finally:
        stop.set()
        await worker_task
        await state.engine.dispose()


app = FastAPI(title="Flipbook 工作台", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().server.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    detail = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    return JSONResponse({"detail": None, **detail}, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    return JSONResponse({"code": "invalid_request", "message": "请求参数不对",
                         "detail": jsonable_encoder(exc.errors())}, status_code=422)


for r in (projects.router, takes.router, assets.router, jobs.router, connections.router, library.router):
    app.include_router(r, prefix="/api/v1")


@app.get("/api/v1/health")
async def health():
    return {"ok": True}
