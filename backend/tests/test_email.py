"""Email (D-063): priority queues, the daily cap in Redis, delivery outcomes, Brevo, templates."""

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from redis import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.integrations.email import (
    BREVO_URL,
    BrevoProvider,
    OutgoingEmail,
    ProviderRejected,
    ProviderUnavailable,
)
from app.modules.email import quota
from app.modules.email.service import Outcome, deliver, queue_email
from app.modules.email.templates import render
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, _reset, make_settings

NOW = datetime(2026, 12, 24, 15, 0, tzinfo=UTC)


@pytest.fixture
def redis() -> Redis:
    client = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    client.flushdb()
    return client


@pytest.fixture
async def sessionmaker(migrated: None) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    await _reset()
    engine = create_async_engine(TEST_DATABASE_URL)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


def small_cap() -> Settings:
    return make_settings(email_daily_cap=10, email_security_reserve=3, email_party_reserve=3)


def test_cap_reserves_room_for_higher_priorities(redis: Redis) -> None:
    s = small_cap()
    sent = {p: 0 for p in quota.PRIORITIES}
    order: tuple[quota.Priority, ...] = ("bulk",) * 8 + ("party",) * 8 + ("security",) * 8
    for priority in order:
        if quota.try_reserve(redis, priority, s, NOW):
            sent[priority] += 1
    # Bulk stops at 10-3-3 = 4; party at 10-3 = 7; security never stops.
    assert sent == {"bulk": 4, "party": 3, "security": 8}
    assert quota.sent_today(redis, NOW) == 15


def test_cap_is_per_utc_day_and_release_gives_back(redis: Redis) -> None:
    s = small_cap()
    for _ in range(4):
        assert quota.try_reserve(redis, "bulk", s, NOW)
    assert not quota.try_reserve(redis, "bulk", s, NOW)
    quota.release(redis, NOW)
    assert quota.try_reserve(redis, "bulk", s, NOW)
    tomorrow = NOW + timedelta(days=1)
    assert quota.try_reserve(redis, "bulk", s, tomorrow)
    assert quota.next_day_start(NOW) == datetime(2026, 12, 25, 0, 5, tzinfo=UTC)
    assert 0 < redis.ttl(quota.day_key(NOW)) <= 48 * 3600


class FakeProvider:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.sent: list[OutgoingEmail] = []

    def send(self, message: OutgoingEmail) -> str:
        if self.error:
            raise self.error
        self.sent.append(message)
        return "msg-1"


async def queued(
    sm: async_sessionmaker[AsyncSession], priority: str = "security", **kw: Any
) -> dict[str, Any]:
    captured: list[dict[str, Any]] = []
    async with sm() as session:
        await queue_email(
            session,
            user_id=None,
            to="ada@example.com",
            name="Ada",
            template="verify_email",
            priority=priority,  # type: ignore[arg-type]
            context={"name": "Ada", "link": "https://app.example/verify?token=abc"},
            enqueue=lambda payload, queue: captured.append({**payload, "_queue": queue}),
            **kw,
        )
    return captured[0]


async def status_of(sm: async_sessionmaker[AsyncSession], event_id: str) -> tuple[str, str | None]:
    async with sm() as session:
        row = (
            await session.execute(
                text("SELECT status, provider_message_id FROM email_events WHERE id = :id"),
                {"id": uuid.UUID(event_id)},
            )
        ).one()
    return row[0], row[1]


async def test_queue_routes_by_priority(sessionmaker: async_sessionmaker[AsyncSession]) -> None:
    for priority, queue in quota.QUEUE.items():
        payload = await queued(sessionmaker, priority)
        assert payload["_queue"] == queue
        assert (await status_of(sessionmaker, payload["event_id"]))[0] == "queued"


async def test_deliver_sends_and_records(
    redis: Redis, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    payload = await queued(sessionmaker)
    provider = FakeProvider()
    outcome = await deliver(
        payload,
        settings=small_cap(),
        redis=redis,
        provider=provider,
        sessionmaker=sessionmaker,
        now=NOW,
    )
    assert outcome == Outcome.SENT
    assert provider.sent[0].to == "ada@example.com"
    assert provider.sent[0].tag == "verify_email"
    assert await status_of(sessionmaker, payload["event_id"]) == ("sent", "msg-1")


async def test_deliver_holds_bulk_at_the_cap_but_never_security(
    redis: Redis, sessionmaker: async_sessionmaker[AsyncSession], caplog: pytest.LogCaptureFixture
) -> None:
    s = small_cap()
    redis.set(quota.day_key(NOW), 9)
    bulk = await queued(sessionmaker, "bulk")
    outcome = await deliver(
        bulk, settings=s, redis=redis, provider=FakeProvider(), sessionmaker=sessionmaker, now=NOW
    )
    assert outcome == Outcome.HELD
    assert (await status_of(sessionmaker, bulk["event_id"]))[0] == "held"
    assert "email_held_daily_cap" in caplog.text
    redis.set(quota.day_key(NOW), 500)
    security = await queued(sessionmaker, "security")
    outcome = await deliver(
        security,
        settings=s,
        redis=redis,
        provider=FakeProvider(),
        sessionmaker=sessionmaker,
        now=NOW,
    )
    assert outcome == Outcome.SENT


async def test_deliver_retry_failed_and_expired(
    redis: Redis, sessionmaker: async_sessionmaker[AsyncSession]
) -> None:
    s = small_cap()
    payload = await queued(sessionmaker)
    outcome = await deliver(
        payload,
        settings=s,
        redis=redis,
        provider=FakeProvider(ProviderUnavailable("down")),
        sessionmaker=sessionmaker,
        now=NOW,
    )
    assert outcome == Outcome.RETRY
    # A send that did not go out is not counted.
    assert quota.sent_today(redis, NOW) == 0
    outcome = await deliver(
        payload,
        settings=s,
        redis=redis,
        provider=FakeProvider(ProviderRejected("bad")),
        sessionmaker=sessionmaker,
        now=NOW,
    )
    assert outcome == Outcome.FAILED
    assert (await status_of(sessionmaker, payload["event_id"]))[0] == "failed"
    late = await queued(sessionmaker, expires_at=NOW - timedelta(minutes=1))
    outcome = await deliver(
        late, settings=s, redis=redis, provider=FakeProvider(), sessionmaker=sessionmaker, now=NOW
    )
    assert outcome == Outcome.EXPIRED


def brevo(
    status: int, body: dict[str, Any] | None = None
) -> tuple[BrevoProvider, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, json=body or {})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    return BrevoProvider("key-123", "no-reply@example.com", "Afterglow", client), seen


MESSAGE = OutgoingEmail(
    to="ada@example.com", to_name="Ada", subject="Hi", text="t", html="<p>h</p>", tag="verify_email"
)


def test_brevo_success_sends_the_documented_payload() -> None:
    provider, seen = brevo(201, {"messageId": "<abc@smtp-relay>"})
    assert provider.send(MESSAGE) == "<abc@smtp-relay>"
    request = seen[0]
    assert str(request.url) == BREVO_URL
    assert request.headers["api-key"] == "key-123"
    body = httpx.Response(200, content=request.content).json()
    assert body["to"] == [{"email": "ada@example.com", "name": "Ada"}]
    assert body["sender"] == {"email": "no-reply@example.com", "name": "Afterglow"}
    assert body["htmlContent"] == "<p>h</p>"
    assert body["tags"] == ["verify_email"]


@pytest.mark.parametrize("status", [401, 402, 403, 429, 500, 503])
def test_brevo_temporary_failures(status: int) -> None:
    provider, _ = brevo(status)
    with pytest.raises(ProviderUnavailable):
        provider.send(MESSAGE)


def test_brevo_permanent_failure() -> None:
    provider, _ = brevo(400, {"code": "invalid_parameter"})
    with pytest.raises(ProviderRejected):
        provider.send(MESSAGE)


def test_brevo_network_error_is_temporary() -> None:
    def boom(_r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    provider = BrevoProvider("k", "a@b.c", "A", httpx.Client(transport=httpx.MockTransport(boom)))
    with pytest.raises(ProviderUnavailable):
        provider.send(MESSAGE)


@pytest.mark.parametrize(
    "template", ["verify_email", "password_reset", "signup_existing", "deletion_scheduled"]
)
def test_templates_escape_and_carry_the_link(template: str) -> None:
    out = render(
        template,
        "Afterglow",
        {"name": "<Ada>", "link": "https://app.example/x?token=a&b=1", "date": "31 December 2026"},
    )
    assert "<Ada>" not in out.html
    assert "https://app.example/x?token=a&amp;b=1" in out.html
    assert "https://app.example/x?token=a&b=1" in out.text
    assert out.subject
    # No purple anywhere (spec rule 9): only the palette colours.
    for colour in ("#800080", "#8b5cf6", "#7c3aed", "#a855f7", "purple"):
        assert colour not in out.html.lower()
