"""Realtime connection caps (D-077): guests per IP address and signed-in viewers per account,
counted across processes in Redis, refused with a clear code and close code 4429, freed when
a socket closes, and leases from a crashed process lapse. Allow and deny tests for each."""

import asyncio
import json
import time
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from typing import Any

import pytest
from redis.asyncio import Redis
from websockets.exceptions import ConnectionClosed

from app.core.config import Settings
from app.realtime import limits
from tests.conftest import TEST_REDIS_URL, Stack, make_settings
from tests.test_circles_api import viewer
from tests.test_realtime_gateway import connect, serving, subscribe


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        realtime_connections_per_account=2,
        realtime_guest_connections_per_ip=3,
    )


@pytest.fixture
async def server(stack: Stack) -> AsyncIterator[str]:
    async with serving(stack) as url:
        yield url


async def refused(ws: Any) -> tuple[dict[str, Any], int | None, str]:
    message: dict[str, Any] = json.loads(await asyncio.wait_for(ws.recv(), 5))
    try:
        await asyncio.wait_for(ws.recv(), 5)
    except ConnectionClosed as closed:
        frame = closed.rcvd
        return message, frame.code if frame else None, frame.reason if frame else ""
    raise AssertionError("the socket stayed open")


async def lease_count(prefix: str) -> int:
    redis = Redis.from_url(TEST_REDIS_URL)
    try:
        total = 0
        async for key in redis.scan_iter(f"rt:conns:{prefix}:*"):
            total += int(await redis.zcard(key))
        return total
    finally:
        await redis.aclose()


async def test_guests_are_capped_per_ip_and_a_closed_socket_frees_its_place(
    server: str,
) -> None:
    async with AsyncExitStack() as open_sockets:
        sockets = [await open_sockets.enter_async_context(connect(server)) for _ in range(3)]
        for ws in sockets:
            await subscribe(ws, at=10)
        assert await lease_count("ip") == 3
        async with connect(server) as fourth:
            message, code, reason = await refused(fourth)
        assert message["type"] == "error" and message["code"] == "CONNECTION_LIMIT_IP"
        assert message["limit"] == 3 and "Close another tab" in message["message"]
        assert (code, reason) == (4429, "CONNECTION_LIMIT_IP")
        await sockets[0].close()
        for _ in range(50):
            if await lease_count("ip") == 2:
                break
            await asyncio.sleep(0.05)
        async with connect(server) as again:
            assert (await subscribe(again, at=10))["type"] == "presence"


async def test_accounts_are_capped_on_their_own_not_by_the_guests_on_their_network(
    server: str, stack: Stack
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    async with AsyncExitStack() as open_sockets:
        # Three guests fill this IP's guest places; Ada's sockets still open.
        for _ in range(3):
            await subscribe(await open_sockets.enter_async_context(connect(server)), at=1)
        for _ in range(2):
            ws = await open_sockets.enter_async_context(connect(server, ada))
            await subscribe(ws, at=1)
        async with connect(server, ada) as third:
            message, code, reason = await refused(third)
        assert message["code"] == "CONNECTION_LIMIT_ACCOUNT" and message["limit"] == 2
        assert (code, reason) == (4429, "CONNECTION_LIMIT_ACCOUNT")
        # Another account is counted separately.
        async with connect(server, bayo) as other:
            assert (await subscribe(other, at=1))["type"] == "presence"


async def test_leases_of_a_crashed_process_lapse(settings: Settings) -> None:
    redis = Redis.from_url(TEST_REDIS_URL)
    try:
        key, cap, _code = limits.key_for(settings, None, "203.0.113.9")
        assert cap == 3
        # Three leases a dead process never renewed, expired a second ago.
        await redis.zadd(key, {f"dead{i}": time.time() - 1 for i in range(3)})
        lease = await limits.take(redis, settings, None, "203.0.113.9")
        assert isinstance(lease, limits.Lease)
        assert await redis.zcard(key) == 1
        # Live ones count: fill the rest, and the next is refused.
        for _ in range(2):
            assert isinstance(await limits.take(redis, settings, None, "203.0.113.9"), limits.Lease)
        full = await limits.take(redis, settings, None, "203.0.113.9")
        assert isinstance(full, limits.Refused) and full.code == "CONNECTION_LIMIT_IP"
        # The IP is never stored as written.
        assert "203.0.113.9" not in key
        await limits.release(redis, lease)
        assert await redis.zcard(key) == 2
    finally:
        await redis.aclose()


def test_caps_must_be_at_least_one() -> None:
    with pytest.raises(ValueError, match="at least 1"):
        make_settings(realtime_connections_per_account=0)
