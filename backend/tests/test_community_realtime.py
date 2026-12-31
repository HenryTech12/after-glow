"""The group channel over the realtime gateway (D-137): members only; a message arrives in
full without its author's account; posts by people the reader blocked are not sent, posts by
people they muted arrive as a reload; cards, polls and votes arrive as a reload; removals."""

import json
from collections.abc import AsyncIterator
from typing import Any

import pytest

from app.core.config import Settings
from tests.conftest import Browser, Stack, make_settings
from tests.test_catalogue_api import seed
from tests.test_circles_api import viewer
from tests.test_community_api import joined, make_group, person_of, post
from tests.test_realtime_gateway import connect, nothing_of, serving, until

API = "/api/v1"


@pytest.fixture
def settings() -> Settings:
    return make_settings(country_header="cf-ipcountry")


@pytest.fixture
async def server(stack: Stack) -> AsyncIterator[str]:
    await seed()
    async with serving(stack) as url:
        yield url


@pytest.fixture
async def ada(stack: Stack, server: str) -> Browser:
    return await viewer(stack, "ada@example.com", "Ada")


@pytest.fixture
async def bayo(stack: Stack, server: str) -> Browser:
    return await viewer(stack, "bayo@example.com", "Bayo")


@pytest.fixture
async def chi(stack: Stack, server: str) -> Browser:
    return await viewer(stack, "chi@example.com", "Chi")


async def listen(ws: Any, group_id: str, **extra: Any) -> None:
    await ws.send(json.dumps({"type": "subscribe", "channel": f"group:{group_id}", **extra}))
    await until(ws, "subscribed")


async def test_only_members_may_subscribe(server: str, ada: Browser, bayo: Browser) -> None:
    public = await make_group(ada, visibility="public")
    private = await make_group(ada, name="Just us")
    async with connect(server, bayo) as ws:
        await ws.send(json.dumps({"type": "subscribe", "channel": f"group:{public['id']}"}))
        assert (await until(ws, "error"))["code"] == "GROUP_NOT_MEMBER"
        await ws.send(json.dumps({"type": "subscribe", "channel": f"group:{private['id']}"}))
        assert (await until(ws, "error"))["code"] == "GROUP_NOT_FOUND"
    async with connect(server) as guest:
        await guest.send(json.dumps({"type": "subscribe", "channel": f"group:{public['id']}"}))
        assert (await until(guest, "error"))["code"] == "UNAUTHENTICATED"


async def test_members_get_messages_reloads_and_removals(
    server: str, ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    async with connect(server, bayo) as ws:
        await listen(ws, g["id"])
        sent = (await post(ada, g["id"], text="Tonight at 8?")).json()
        got = await until(ws, "post")
        assert got["post"]["text"] == "Tonight at 8?" and got["post"]["mine"] is False
        assert "user" not in got and got["id"]
        await post(ada, g["id"], kind="poll", question="Which one?", options=["A", "B"])
        assert (await until(ws, "changed"))["channel"] == f"group:{g['id']}"
        await ada.delete(f"{API}/groups/{g['id']}/posts/{sent['id']}")
        assert (await until(ws, "post_removed"))["post_id"] == sent["id"]


async def test_blocked_authors_are_not_sent_and_muted_ones_reload(
    server: str, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    await ada.put(f"{API}/people/{await person_of(ada, bayo, 'Bayo')}/block")
    await ada.put(f"{API}/people/{await person_of(ada, chi, 'Chi')}/mute")
    async with connect(server, ada) as ws:
        await listen(ws, g["id"])
        await post(bayo, g["id"], text="from a blocked person")
        await nothing_of(ws, "post")
        await post(chi, g["id"], text="from a muted person")
        await until(ws, "changed")
        await nothing_of(ws, "post")


async def test_a_reconnecting_member_gets_what_they_missed(
    server: str, ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    async with connect(server, bayo) as ws:
        await listen(ws, g["id"])
        await post(ada, g["id"], text="first")
        last = (await until(ws, "post"))["id"]
    await post(ada, g["id"], text="while you were away")
    async with connect(server, bayo) as ws:
        await ws.send(
            json.dumps({"type": "subscribe", "channel": f"group:{g['id']}", "since": last})
        )
        assert (await until(ws, "post"))["post"]["text"] == "while you were away"
        await until(ws, "subscribed")
