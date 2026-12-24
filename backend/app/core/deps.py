"""Request-scoped dependencies: database session, Redis, settings, outbound HTTP."""

from collections.abc import AsyncIterator
from typing import Annotated

import httpx
from fastapi import Depends, Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings


async def _db(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.db.sessionmaker() as session:
        yield session


def _redis(request: Request) -> Redis:
    redis: Redis = request.app.state.redis
    return redis


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _http(request: Request) -> httpx.AsyncClient:
    client: httpx.AsyncClient = request.app.state.http
    return client


DbSession = Annotated[AsyncSession, Depends(_db)]
RedisClient = Annotated[Redis, Depends(_redis)]
AppSettings = Annotated[Settings, Depends(_settings)]
HttpClient = Annotated[httpx.AsyncClient, Depends(_http)]


def client_ip(request: Request) -> str:
    # Behind a proxy, uvicorn's --forwarded-allow-ips sets request.client from X-Forwarded-For.
    return request.client.host if request.client else "unknown"
