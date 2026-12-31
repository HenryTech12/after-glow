"""The WebSocket gateway over a real server and socket (D-077): cross-site origins refused,
live comments to subscribers, the spoiler-safe position filter on the wire, blocked authors
left out, backfill after a reconnect and `resync` after a gap, Data Saver batches, reaction
bursts, presence, and kids profiles refused."""

import asyncio
import contextlib
import json
import socket
from collections.abc import AsyncIterator
from typing import Any

import pytest
import uvicorn
import websockets
from websockets.exceptions import InvalidStatus

from app.core.config import Settings
from app.realtime import bus, gateway
from tests.conftest import Browser, Stack, make_settings
from tests.test_catalogue_api import seed
from tests.test_circles_api import FILM, mode, no_slow_mode, viewer

API = "/api/v1"
ORIGIN = "http://localhost:3000"


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        realtime_reaction_flush_ms=250,
        realtime_backlog=50,
    )


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@contextlib.asynccontextmanager
async def serving(stack: Stack) -> AsyncIterator[str]:
    """The same app instance, also served on a real port for WebSocket clients."""
    await seed()
    port = _free_port()
    config = uvicorn.Config(
        stack.app, host="127.0.0.1", port=port, lifespan="off", log_level="warning"
    )
    srv = uvicorn.Server(config)
    task = asyncio.create_task(srv.serve())
    while not srv.started:  # noqa: ASYNC110 (uvicorn offers a flag, not an event)
        await asyncio.sleep(0.02)
    try:
        yield f"ws://127.0.0.1:{port}{API}/ws"
    finally:
        srv.should_exit = True
        await task


@pytest.fixture
async def server(stack: Stack) -> AsyncIterator[str]:
    async with serving(stack) as url:
        yield url


def cookie_of(b: Browser) -> str:
    return "; ".join(f"{k}={v}" for k, v in b.http.cookies.items())


@contextlib.asynccontextmanager
async def connect(url: str, b: Browser | None = None, origin: str = ORIGIN) -> AsyncIterator[Any]:
    headers = {"cookie": cookie_of(b)} if b else {}
    async with websockets.connect(url, origin=origin, additional_headers=headers) as ws:  # type: ignore[arg-type]
        yield ws


async def until(ws: Any, kind: str, within: float = 5) -> dict[str, Any]:
    async with asyncio.timeout(within):
        while True:
            message: dict[str, Any] = json.loads(await ws.recv())
            if message.get("type") == kind:
                return message


async def nothing_of(ws: Any, kind: str, wait: float = 0.6) -> None:
    with contextlib.suppress(TimeoutError):
        async with asyncio.timeout(wait):
            while True:
                message = json.loads(await ws.recv())
                assert message.get("type") != kind, message


async def subscribe(ws: Any, **extra: Any) -> dict[str, Any]:
    await ws.send(json.dumps({"type": "subscribe", "channel": f"circle:{FILM}", **extra}))
    return await until(ws, "presence")


async def say(b: Browser, at: float, text: str) -> dict[str, Any]:
    await no_slow_mode()
    r = await b.post(f"{API}/circles/{FILM}/comments", json={"text": text, "movie_time_sec": at})
    assert r.status_code == 201, r.text
    return dict(r.json())


@pytest.fixture
async def ada(stack: Stack) -> Browser:
    b = await viewer(stack, "ada@example.com", "Ada")
    await mode(b, "public")
    return b


async def test_other_sites_cannot_open_a_socket(server: str, ada: Browser) -> None:
    with pytest.raises(InvalidStatus):
        async with connect(server, ada, origin="https://evil.example"):
            pass


async def test_comments_arrive_live_within_the_viewers_position(
    server: str, stack: Stack, ada: Browser
) -> None:
    async with connect(server) as guest:
        hello = await subscribe(guest, at=100)
        assert hello["viewers"] == 0
        await say(ada, 90, "right now")
        got = await until(guest, "comment")
        assert got["comment"]["text"] == "right now" and got["id"]
        assert "user" not in got
        # Far ahead of this viewer: not sent at all.
        await say(ada, 2000, "the ending")
        await nothing_of(guest, "comment")
        # Once they get there, it comes in the window load, not on the wire.
        await guest.send(json.dumps({"type": "position", "channel": f"circle:{FILM}", "at": 1990}))
        await say(ada, 1995, "here we go")
        assert (await until(guest, "comment"))["comment"]["text"] == "here we go"


async def test_private_comments_and_deletions(server: str, ada: Browser) -> None:
    async with connect(server) as guest:
        await subscribe(guest, at=500)
        await mode(ada, "private")
        await say(ada, 10, "just for me")
        await nothing_of(guest, "comment")
        await mode(ada, "public")
        posted = await say(ada, 20, "for everyone")
        await until(guest, "comment")
        assert (await ada.delete(f"{API}/circles/comments/{posted['id']}")).status_code == 204
        assert (await until(guest, "removed"))["comment_id"] == posted["id"]


async def test_blocked_authors_are_not_sent(server: str, stack: Stack, ada: Browser) -> None:
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    first = await say(ada, 10, "first words")
    await bayo.post(f"{API}/circles/comments/{first['id']}/block-author")
    async with connect(server, bayo) as ws:
        await subscribe(ws, at=500)
        await say(ada, 20, "more words")
        await nothing_of(ws, "comment")


async def test_reconnecting_backfills_what_was_missed_or_asks_for_a_reload(
    server: str, stack: Stack, ada: Browser
) -> None:
    async with connect(server) as ws:
        await subscribe(ws, at=500)
        await say(ada, 10, "before the drop")
        last = (await until(ws, "comment"))["id"]
    await say(ada, 20, "missed one")
    await say(ada, 30, "missed two")
    async with connect(server) as ws:
        await ws.send(
            json.dumps({"type": "subscribe", "channel": f"circle:{FILM}", "since": last, "at": 500})
        )
        texts = [(await until(ws, "comment"))["comment"]["text"] for _ in range(2)]
        assert texts == ["missed one", "missed two"]
    # More than the stream keeps went by: the client reloads the window instead.
    redis = stack.app.state.redis
    for i in range(400):
        await bus.publish(redis, f"circle:{FILM}", {"type": "noop", "n": i}, 50)
    async with connect(server) as ws:
        await ws.send(
            json.dumps({"type": "subscribe", "channel": f"circle:{FILM}", "since": last, "at": 500})
        )
        await until(ws, "resync")


async def test_data_saver_batches_updates_and_skips_reaction_bursts(
    server: str, stack: Stack, ada: Browser, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gateway, "LOW_RATE_SECONDS", 1)
    async with connect(server) as saver, connect(server) as normal:
        await subscribe(saver, at=500, rate="low")
        await subscribe(normal, at=500)
        await say(ada, 10, "one")
        await say(ada, 11, "two")
        await ada.post(f"{API}/circles/{FILM}/reactions", json={"counts": {"🔥": 3}, "at_sec": 10})
        burst = await until(normal, "reactions")
        assert burst["counts"] == {"🔥": 3}
        batch = await until(saver, "batch", within=4)
        kinds = [e["type"] for e in batch["events"]]
        assert kinds.count("comment") == 2 and "reactions" not in kinds


async def test_kids_profiles_and_unknown_channels_are_refused(server: str, stack: Stack) -> None:
    mum = await stack.signup(email="mum@example.com", name="Mum")
    kid = (await mum.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    await mum.post(f"{API}/profiles/{kid['id']}/select")
    async with connect(server, mum) as ws:
        await ws.send(json.dumps({"type": "subscribe", "channel": f"circle:{FILM}"}))
        assert (await until(ws, "error"))["code"] == "CIRCLES_OFF"
        await ws.send(json.dumps({"type": "subscribe", "channel": "group:secret"}))
        assert (await until(ws, "error"))["code"] == "COMMUNITY_KIDS"
        await ws.send(json.dumps({"type": "subscribe", "channel": "lobby:secret"}))
        assert (await until(ws, "error"))["code"] == "CHANNEL_REFUSED"
        await ws.send(json.dumps({"type": "ping"}))
        await until(ws, "pong")
