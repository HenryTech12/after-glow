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


# --- Accounts (Increment 4): a migrated, empty database and a browser-like client -------------

import re  # noqa: E402
from dataclasses import dataclass, field  # noqa: E402
from typing import Any  # noqa: E402

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from redis.asyncio import Redis  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import create_async_engine  # noqa: E402

from app.modules.circles.starter_words import STARTER_WORDS  # noqa: E402

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}
PASSWORD = "lagos2024nights"


@pytest.fixture(scope="session")
def migrated() -> None:
    config = Config("alembic.ini")
    config.attributes["database_url"] = TEST_DATABASE_URL
    command.upgrade(config, "head")


async def _reset() -> None:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        tables = [
            row[0]
            for row in await conn.execute(
                text(
                    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' "
                    "AND tablename NOT IN ('alembic_version', 'roles')"
                )
            )
        ]
        if tables:
            await conn.execute(text(f"TRUNCATE {', '.join(tables)} CASCADE"))
        # The starter blocked words come with migration 0010: put them back as it left them.
        await conn.execute(
            text(
                "INSERT INTO circle_blocked_words (word, kind, language, starter) "
                "VALUES (:word, :kind, :language, true)"
            ),
            [
                {"word": w, "kind": "phrase" if " " in w else "word", "language": lang}
                for w, lang in STARTER_WORDS
            ],
        )
    await engine.dispose()
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.flushdb()
    await redis.aclose()


@dataclass
class Browser:
    """One device: keeps its cookies and, like the web app, the CSRF token from the last
    response, sent back on every change."""

    http: AsyncClient
    csrf: str | None = None
    send_csrf: bool = True

    async def request(self, method: str, url: str, **kwargs: Any) -> Any:
        headers = dict(kwargs.pop("headers", {}) or {})
        if method in UNSAFE and self.csrf and self.send_csrf:
            headers.setdefault("x-csrf-token", self.csrf)
        response = await self.http.request(method, url, headers=headers, **kwargs)
        if "x-csrf-token" in response.headers:
            self.csrf = response.headers["x-csrf-token"]
        elif response.status_code < 400 and url.endswith(("/logout", "/revoke-all")):
            self.csrf = None
        return response

    async def get(self, url: str, **kw: Any) -> Any:
        return await self.request("GET", url, **kw)

    async def post(self, url: str, **kw: Any) -> Any:
        return await self.request("POST", url, **kw)

    async def put(self, url: str, **kw: Any) -> Any:
        return await self.request("PUT", url, **kw)

    async def patch(self, url: str, **kw: Any) -> Any:
        return await self.request("PATCH", url, **kw)

    async def delete(self, url: str, **kw: Any) -> Any:
        return await self.request("DELETE", url, **kw)


@dataclass
class Stack:
    app: FastAPI
    outbox: list[tuple[dict[str, Any], str]] = field(default_factory=list)
    browsers: list[AsyncClient] = field(default_factory=list)

    async def browser(
        self,
        user_agent: str = "Mozilla/5.0 (Linux; Android 14) Chrome/130",
        ip: str = "203.0.113.7",
    ) -> Browser:
        http = AsyncClient(
            transport=ASGITransport(app=self.app, client=(ip, 5000)),
            base_url="http://test",
            headers={"user-agent": user_agent},
        )
        self.browsers.append(http)
        return Browser(http)

    def link(self, template: str) -> str:
        """The token in the newest email of `template`."""
        for payload, _queue in reversed(self.outbox):
            if payload["template"] == template:
                match = re.search(r"token=([\w-]+)", payload["context"]["link"])
                assert match
                return match.group(1)
        raise AssertionError(f"no {template} email queued")

    async def signup(
        self, email: str = "ada@example.com", name: str = "Ada", password: str = PASSWORD
    ) -> Browser:
        """A new account, made the way people make one: sign up, then open the email link (which
        creates the account and signs this browser in)."""
        b = await self.browser()
        r = await b.post(
            "/api/v1/auth/signup",
            json={"email": email, "password": password, "display_name": name},
        )
        assert r.status_code == 202, r.text
        r = await b.post("/api/v1/auth/verify", json={"token": self.link("verify_email")})
        assert r.status_code == 200, r.text
        return b


@pytest.fixture
async def stack(migrated: None, settings: Settings) -> AsyncIterator[Stack]:
    await _reset()
    app = create_app(settings)
    async with LifespanManager(app):
        s = Stack(app=app)
        app.state.email_enqueue = lambda payload, queue: s.outbox.append((payload, queue))
        try:
            yield s
        finally:
            for http in s.browsers:
                await http.aclose()


async def sql(statement: str, **params: object) -> None:
    """Changes the test database directly (to age a session, expire a link...)."""
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(text(statement), params)
    await engine.dispose()


async def skip_waits() -> None:
    """Ends every sign-in delay now (as if its seconds had passed); the failure counts stay."""
    redis = Redis.from_url(TEST_REDIS_URL)
    keys = [key async for key in redis.scan_iter("rl:*:wait:*")]
    if keys:
        await redis.delete(*keys)
    await redis.aclose()


async def grant(email: str, *roles: str) -> None:
    """Gives roles directly in the database (how the first admin is made: see RUNBOOK)."""
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        for role in roles:
            await conn.execute(
                text(
                    "INSERT INTO user_roles (user_id, role) "
                    "SELECT id, :role FROM users WHERE email = :email"
                ),
                {"role": role, "email": email},
            )
    await engine.dispose()


async def stub_titles(*ids: str) -> None:
    """Bare catalogue rows for these ids: library tests only need the titles to exist."""
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO countries VALUES ('NG', 'Nigeria') ON CONFLICT DO NOTHING")
        )
        await conn.execute(
            text("INSERT INTO languages VALUES ('en', 'English') ON CONFLICT DO NOTHING")
        )
        await conn.execute(
            text(
                "INSERT INTO titles (id, slug, title, kind, status, year, runtime_min, "
                "age_rating, min_age, tagline, synopsis, country, original_language, quality, "
                "is_new, popularity, rating_avg, rating_count) "
                "SELECT i, i, i, 'movie', 'published', 2026, 90, 'All', 0, '', '', 'NG', 'en', "
                "'HD', false, 0, 0, 0 FROM unnest(CAST(:ids AS text[])) AS i "
                "ON CONFLICT DO NOTHING"
            ),
            {"ids": list(ids)},
        )
    await engine.dispose()
