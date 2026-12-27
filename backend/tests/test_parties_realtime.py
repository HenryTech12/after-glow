"""The party channel over the realtime gateway (D-080): only members in the room may
subscribe; on subscribe they get the host's playback (with the server's time) and who is in
the room; then sync, chat (without blocked authors), typing and party changes; clock pings."""

import asyncio
import json
import time
from collections.abc import AsyncIterator
from typing import Any

import pytest

from app.core.config import Settings
from tests.conftest import Browser, Stack, make_settings
from tests.test_parties_api import calm, join, person, start
from tests.test_realtime_gateway import connect, nothing_of, serving, until

API = "/api/v1"


@pytest.fixture
def settings() -> Settings:
    return make_settings(country_header="cf-ipcountry", party_chat_slow_mode_seconds=1)


@pytest.fixture
async def server(stack: Stack) -> AsyncIterator[str]:
    async with serving(stack) as url:
        yield url


@pytest.fixture
async def ada(stack: Stack, server: str) -> Browser:
    return await person(stack, "ada@example.com", "Ada")


@pytest.fixture
async def bayo(stack: Stack, server: str) -> Browser:
    return await person(stack, "bayo@example.com", "Bayo")


async def room(ws: Any, party_id: str) -> dict[str, Any]:
    await ws.send(json.dumps({"type": "subscribe", "channel": f"party:{party_id}"}))
    return await until(ws, "sync")


async def test_outsiders_and_guests_cannot_subscribe(
    server: str, ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    async with connect(server, bayo) as ws:
        await ws.send(json.dumps({"type": "subscribe", "channel": f"party:{p['id']}"}))
        assert (await until(ws, "error"))["code"] == "PARTY_NOT_FOUND"
    async with connect(server) as guest:
        await guest.send(json.dumps({"type": "subscribe", "channel": f"party:{p['id']}"}))
        assert (await until(guest, "error"))["code"] == "UNAUTHENTICATED"


async def test_members_get_the_playback_presence_and_then_sync(
    server: str, ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    await ada.put(f"{API}/parties/{p['id']}/playback", json={"position_sec": 42, "playing": False})
    await join(bayo, p["code"])
    async with connect(server, ada) as host, connect(server, bayo) as guest:
        first = await room(guest, p["id"])
        assert first["playback"]["position_sec"] == 42 and first["server_time"]
        await room(host, p["id"])
        online = await until(guest, "presence")
        while len(online.get("online", [])) < 2:
            online = await until(guest, "presence")
        me = (await ada.get(f"{API}/parties/{p['id']}")).json()["me"]
        assert me in online["online"]
        await ada.put(
            f"{API}/parties/{p['id']}/playback", json={"position_sec": 300, "playing": True}
        )
        sync = await until(guest, "sync")
        assert sync["playback"] == {**sync["playback"], "position_sec": 300, "playing": True}
        assert sync["by"] == me


async def test_chat_and_typing_reach_the_room_but_not_people_who_blocked_the_author(
    server: str, ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    await join(bayo, p["code"])
    async with connect(server, ada) as host, connect(server, bayo) as guest:
        await room(host, p["id"])
        await room(guest, p["id"])
        await host.send(json.dumps({"type": "typing", "channel": f"party:{p['id']}"}))
        typing = await until(guest, "typing")
        assert typing["name"] == "Ada"
        await calm()
        r = await ada.post(f"{API}/parties/{p['id']}/messages", json={"text": "Lights down"})
        message = await until(guest, "chat")
        while message["message"]["kind"] != "chat":
            message = await until(guest, "chat")
        assert message["message"]["text"] == "Lights down" and "user" not in message
        await bayo.post(f"{API}/parties/{p['id']}/messages/{r.json()['id']}/block-author")
    async with connect(server, bayo) as guest:
        await room(guest, p["id"])
        await calm()
        await ada.post(f"{API}/parties/{p['id']}/messages", json={"text": "Still here"})
        await nothing_of(guest, "chat", wait=0.8)


async def test_a_ping_with_a_clock_comes_back_with_the_servers(server: str, ada: Browser) -> None:
    async with connect(server, ada) as ws:
        sent = int(time.time() * 1000)
        await ws.send(json.dumps({"type": "ping", "t": sent}))
        pong = await until(ws, "pong")
        assert pong["t"] == sent and abs(pong["server"] - sent) < 5000
        assert "channel" not in pong


async def test_a_ping_on_the_room_is_answered_on_the_room_only(server: str, ada: Browser) -> None:
    p = await start(ada)
    async with connect(server, ada) as ws:
        await room(ws, p["id"])
        await ws.send(json.dumps({"type": "ping", "t": 7, "channel": f"party:{p['id']}"}))
        assert (await until(ws, "pong"))["channel"] == f"party:{p['id']}"
        await ws.send(json.dumps({"type": "ping", "t": 8, "channel": "party:someone-else"}))
        other = await until(ws, "pong")
        assert other["t"] == 8 and "channel" not in other


async def test_closing_the_socket_drops_out_of_presence_soon(
    stack: Stack, server: str, ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    await join(bayo, p["code"])
    settings = stack.app.state.settings
    async with connect(server, ada) as host:
        await room(host, p["id"])
        async with connect(server, bayo) as guest:
            await room(guest, p["id"])
        await asyncio.sleep(0.2)
        from app.modules.parties import presence

        here = await presence.online(
            stack.app.state.redis, p["id"], settings.party_presence_stale_seconds, time.time() + 6
        )
        assert len(here) == 1
