import os
from collections.abc import AsyncIterator

import pytest
from asgi_lifespan import LifespanManager
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.core.config import Settings
from app.main import create_app

TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+asyncpg://afterglow:afterglow@localhost:5432/afterglow_test",
)
TEST_REDIS_URL = os.environ.get("TEST_REDIS_URL", "redis://localhost:6379/15")


def make_settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "environment": "test",
        "database_url": TEST_DATABASE_URL,
        "redis_url": TEST_REDIS_URL,
        "health_check_timeout": 1.0,
    }
    values.update(overrides)
    return Settings.model_validate(values)


async def _client_for(settings: Settings) -> AsyncIterator[AsyncClient]:
    app: FastAPI = create_app(settings)
    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        yield client


@pytest.fixture
def settings() -> Settings:
    return make_settings()


@pytest.fixture
async def client(settings: Settings) -> AsyncIterator[AsyncClient]:
    async for c in _client_for(settings):
        yield c


@pytest.fixture
async def broken_client() -> AsyncIterator[AsyncClient]:
    """An app whose Postgres and Redis are unreachable (nothing listens on port 1)."""
    settings = make_settings(
        database_url="postgresql+asyncpg://afterglow:afterglow@127.0.0.1:1/none",
        redis_url="redis://127.0.0.1:1/0",
    )
    async for c in _client_for(settings):
        yield c
