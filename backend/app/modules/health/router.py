"""Liveness and readiness probes."""

import asyncio
import time
from collections.abc import Awaitable
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.api import API_PREFIX
from app.workers.heartbeat import HEARTBEAT_KEY

router = APIRouter(prefix=f"{API_PREFIX}/health", tags=["health"])

CheckStatus = Literal["ok", "down"]
WorkerStatus = Literal["ok", "stale", "missing", "unknown"]


class LiveResponse(BaseModel):
    status: Literal["ok"]
    service: str
    environment: str


class ReadyChecks(BaseModel):
    database: CheckStatus
    redis: CheckStatus
    worker: WorkerStatus


class ReadyResponse(BaseModel):
    status: Literal["ok", "unavailable"]
    checks: ReadyChecks


async def _check(probe: Awaitable[object], limit_seconds: float) -> CheckStatus:
    try:
        async with asyncio.timeout(limit_seconds):
            await probe
    except Exception:
        return "down"
    return "ok"


@router.get("/live", response_model=LiveResponse)
async def live(request: Request) -> LiveResponse:
    settings = request.app.state.settings
    return LiveResponse(status="ok", service=settings.brand_name, environment=settings.environment)


@router.get(
    "/ready",
    response_model=ReadyResponse,
    responses={503: {"model": ReadyResponse}},
)
async def ready(request: Request) -> JSONResponse:
    state = request.app.state
    timeout: float = state.settings.health_check_timeout
    database, redis_status = await asyncio.gather(
        _check(state.db.ping(), timeout),
        _check(state.redis.ping(), timeout),
    )

    worker: WorkerStatus = "unknown"
    if redis_status == "ok":
        try:
            async with asyncio.timeout(timeout):
                stamp = await state.redis.get(HEARTBEAT_KEY)
        except Exception:
            worker = "unknown"
        else:
            if stamp is None:
                worker = "missing"
            elif time.time() - float(stamp) > state.settings.worker_heartbeat_max_age:
                worker = "stale"
            else:
                worker = "ok"

    # The worker is reported but does not fail readiness: the API can still serve reads.
    healthy = database == "ok" and redis_status == "ok"
    body = ReadyResponse(
        status="ok" if healthy else "unavailable",
        checks=ReadyChecks(database=database, redis=redis_status, worker=worker),
    )
    return JSONResponse(body.model_dump(), status_code=200 if healthy else 503)
