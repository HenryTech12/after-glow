"""The daily digest (D-143): what waits for it, when it goes, and what it holds."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import text

from app.modules.email import digest
from app.modules.notifications.service import Notice, send
from app.modules.users.settings import QuietHours
from tests.conftest import Stack, make_settings

LAGOS = "Africa/Lagos"  # UTC+1, no daylight saving


def test_next_and_previous_send_follow_local_time_and_quiet_hours() -> None:
    s = make_settings(email_digest_hour=8)
    off = QuietHours(enabled=False, start="22:00", end="07:00", timezone=LAGOS)
    now = datetime(2027, 1, 5, 6, 30, tzinfo=UTC)  # 07:30 in Lagos
    assert digest.next_send(off, s, now) == datetime(2027, 1, 5, 7, 0, tzinfo=UTC)
    assert digest.previous_send(off, s, now) == datetime(2027, 1, 4, 7, 0, tzinfo=UTC)
    later = datetime(2027, 1, 5, 7, 0, tzinfo=UTC)
    assert digest.previous_send(off, s, later) == later
    # 08:00 falls in quiet hours (22:00 to 09:00): the digest waits for them to end.
    quiet = QuietHours(enabled=True, start="22:00", end="09:00", timezone=LAGOS)
    assert digest.next_send(quiet, s, now) == datetime(2027, 1, 5, 8, 0, tzinfo=UTC)


async def uid(stack: Stack, email: str) -> Any:
    async with stack.app.state.db.sessionmaker() as db:
        return await db.scalar(text("SELECT id FROM users WHERE email = :e"), {"e": email})


async def items(stack: Stack) -> list[tuple[str, int, str]]:
    async with stack.app.state.db.sessionmaker() as db:
        rows = await db.execute(
            text("SELECT key, count, title FROM email_digest_items WHERE sent_at IS NULL")
        )
        return [tuple(r) for r in rows]


async def notify(stack: Stack, notices: list[Notice], now: datetime) -> None:
    async with stack.app.state.db.sessionmaker() as db:
        await send(db, stack.app.state.settings, stack.app.state.email_enqueue, notices, now=now)


def emails(stack: Stack, template: str) -> list[dict[str, Any]]:
    return [p for p, _ in stack.outbox if p.get("template") == template]


async def test_what_can_wait_goes_in_the_digest_and_parties_soon_go_now(stack: Stack) -> None:
    await stack.signup()
    ada = await uid(stack, "ada@example.com")
    now = datetime(2027, 1, 5, 12, 0, tzinfo=UTC)  # 13:00 in Lagos; next digest 08:00 tomorrow
    soon = Notice(
        ada,
        "party_invite",
        "party_invite:soon",
        "Bo invited you",
        "Film",
        "/parties",
        email="party_invite",
        context={"host": "Bo", "title": "Film", "when": "now"},
        at=now + timedelta(hours=2),
    )
    far = Notice(
        ada,
        "party_invite",
        "party_invite:far",
        "Bo invited you",
        "Film 2",
        "/parties",
        email="party_invite",
        context={"host": "Bo", "title": "Film 2", "when": "Friday"},
        at=now + timedelta(days=4),
    )
    arrived = Notice(
        ada,
        "request_arrived",
        "request:1",
        "Okada Kings is here",
        "You asked for it",
        "/title/okada-kings",
        email="request_arrived",
        context={"title": "Okada Kings"},
        priority="bulk",
    )
    await notify(stack, [soon, far, arrived], now)
    sent = emails(stack, "party_invite")
    assert [p["context"]["title"] for p in sent] == ["Film"]
    assert sent[0]["scope"] == "party_invites" and sent[0]["user_id"] == str(ada)
    assert sorted(i[0] for i in await items(stack)) == ["party_invite:far", "request:1"]


async def test_the_digest_goes_once_at_its_time_with_current_preferences(stack: Stack) -> None:
    web = await stack.signup()
    ada = await uid(stack, "ada@example.com")
    await web.put("/api/v1/me/settings", json={"quiet_hours": {"timezone": LAGOS}})
    queued = datetime(2027, 1, 5, 12, 0, tzinfo=UTC)
    notices = [
        Notice(ada, "request_arrived", f"request:{n}", f"Film {n} is here", "", "/x", email="r")
        for n in range(3)
    ]
    await notify(stack, notices, queued)
    sm = stack.app.state.db.sessionmaker
    s = stack.app.state.settings
    # Before 08:00 Lagos the next day: nothing goes.
    before = datetime(2027, 1, 6, 6, 59, tzinfo=UTC)
    assert (await digest.run(sm, s, stack.app.state.email_enqueue, before))["queued"] == 0
    at = datetime(2027, 1, 6, 7, 5, tzinfo=UTC)
    assert (await digest.run(sm, s, stack.app.state.email_enqueue, at))["queued"] == 1
    assert (await digest.run(sm, s, stack.app.state.email_enqueue, at))["queued"] == 0
    [mail] = emails(stack, "digest")
    assert mail["priority"] == "bulk" and mail["scope"] == "digest"
    assert mail["context"]["count"] == "3"
    shown = json.loads(mail["context"]["items"])
    assert {i["title"] for i in shown} == {"Film 0 is here", "Film 1 is here", "Film 2 is here"}
    # Turning the category's email off drops what was waiting: no digest at all.
    await notify(
        stack, [Notice(ada, "request_arrived", "request:9", "F9", "", "/x", email="r")], at
    )
    await web.put(
        "/api/v1/me/settings",
        json={"notifications": {"requests": {"in_app": True, "push": True, "email": False}}},
    )
    nextday = at + timedelta(days=1)
    assert (await digest.run(sm, s, stack.app.state.email_enqueue, nextday))["queued"] == 0
    assert await items(stack) == []


async def test_many_items_are_summed_and_capped(stack: Stack) -> None:
    await stack.signup()
    ada = await uid(stack, "ada@example.com")
    now = datetime(2027, 1, 5, 12, 0, tzinfo=UTC)
    notices = [
        Notice(ada, "request_arrived", f"request:{n}", f"F{n}", "", "/x", email="r")
        for n in range(digest.SHOWN + 3)
    ]
    await notify(stack, notices, now)
    sm = stack.app.state.db.sessionmaker
    await digest.run(
        sm, stack.app.state.settings, stack.app.state.email_enqueue, now + timedelta(days=1)
    )
    [mail] = emails(stack, "digest")
    shown = json.loads(mail["context"]["items"])
    assert len(shown) == digest.SHOWN + 1 and shown[-1]["title"] == "And 3 more"
    assert mail["context"]["count"] == str(digest.SHOWN + 3)
