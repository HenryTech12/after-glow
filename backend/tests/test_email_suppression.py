"""Brevo's webhook, the suppression list, unsubscribe links, the preference centre and the cap
status (D-142, D-143)."""

import json
import re
from typing import Any

import pytest
from redis import Redis
from sqlalchemy import text

from app.core.config import Settings
from app.integrations.email import OutgoingEmail
from app.modules.email import links, quota
from app.modules.email.service import Outcome, deliver
from app.modules.users import settings as user_settings
from tests.conftest import TEST_REDIS_URL, Stack, grant, make_settings, sql

TOKEN = "brevo-webhook-token-for-tests-0123456789"
HOOK = "/api/v1/email/webhooks/brevo"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def settings() -> Settings:
    return make_settings(brevo_webhook_token=TOKEN)


class FakeProvider:
    def __init__(self) -> None:
        self.sent: list[OutgoingEmail] = []

    def send(self, message: OutgoingEmail) -> str:
        self.sent.append(message)
        return f"msg-{len(self.sent)}"


async def run(stack: Stack, payload: dict[str, Any]) -> tuple[str, FakeProvider]:
    provider = FakeProvider()
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    try:
        outcome = await deliver(
            payload,
            settings=stack.app.state.settings,
            redis=redis,
            provider=provider,
            sessionmaker=stack.app.state.db.sessionmaker,
        )
    finally:
        redis.close()
    return outcome, provider


def last(stack: Stack, template: str) -> dict[str, Any]:
    found: dict[str, Any] = next(p for p, _ in reversed(stack.outbox) if p["template"] == template)
    return found


async def test_the_webhook_needs_brevos_token(stack: Stack) -> None:
    web = await stack.browser()
    event = {"event": "hard_bounce", "email": "ada@example.com"}
    assert (await web.post(HOOK, json=event)).status_code == 401
    wrong = {"Authorization": "Bearer not-the-token-not-the-token-xx"}
    assert (await web.post(HOOK, json=event, headers=wrong)).status_code == 401
    assert (await web.post(HOOK, content=b"[", headers=AUTH)).status_code == 400
    big = b"[" + b'{"event":"x"},' * 30000 + b"{}]"
    assert (await web.post(HOOK, content=big, headers=AUTH)).status_code == 413
    r = await web.post(HOOK, json=event, headers=AUTH)
    assert r.status_code == 200 and r.json()["counts"] == {"hard_bounce": 1}


async def test_without_a_token_configured_every_call_is_refused(stack: Stack) -> None:
    stack.app.state.settings.brevo_webhook_token = None
    try:
        web = await stack.browser()
        r = await web.post(HOOK, json={"event": "spam", "email": "a@b.co"}, headers=AUTH)
        assert r.status_code == 401
    finally:
        stack.app.state.settings.brevo_webhook_token = TOKEN


async def test_a_hard_bounce_stops_all_email_even_security(stack: Stack) -> None:
    ada = await stack.signup()
    web = await stack.browser()
    await web.post(HOOK, json=[{"event": "hard_bounce", "email": "ADA@example.com"}], headers=AUTH)
    await ada.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    outcome, provider = await run(stack, last(stack, "password_reset"))
    assert outcome == Outcome.SUPPRESSED and provider.sent == []
    async with stack.app.state.db.sessionmaker() as db:
        status = await db.scalar(
            text("SELECT status FROM email_events WHERE template = 'password_reset'")
        )
        stored = await db.scalar(text("SELECT count(*) FROM email_suppressions"))
        plain = await db.scalar(
            text("SELECT count(*) FROM email_suppressions WHERE address_hash::text LIKE '%ada%'")
        )
    assert status == "suppressed" and stored == 1 and plain == 0
    # The account sees why, and can't lift a hard bounce itself.
    shown = (await ada.get("/api/v1/me/email-status")).json()
    assert shown == {
        "address": "a•••@example.com",
        "state": "suppressed",
        "reason": "hard_bounce",
        "can_resume": False,
    }
    r = await ada.post("/api/v1/me/email-status/resume")
    assert r.status_code == 409 and r.json()["error"]["code"] == "EMAIL_ADDRESS_UNDELIVERABLE"


async def test_soft_bounces_suppress_after_three_and_the_owner_can_resume(stack: Stack) -> None:
    ada = await stack.signup()
    web = await stack.browser()
    for _ in range(2):
        await web.post(
            HOOK, json={"event": "soft_bounce", "email": "ada@example.com"}, headers=AUTH
        )
    assert (await ada.get("/api/v1/me/email-status")).json()["state"] == "delivering"
    await web.post(HOOK, json={"event": "softBounce", "email": "ada@example.com"}, headers=AUTH)
    status = (await ada.get("/api/v1/me/email-status")).json()
    assert status["state"] == "suppressed" and status["can_resume"]
    r = await ada.post("/api/v1/me/email-status/resume")
    assert r.status_code == 200 and r.json()["state"] == "delivering"


async def test_a_complaint_marks_the_message_and_a_later_hard_bounce_wins(stack: Stack) -> None:
    ada = await stack.signup()
    await ada.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    outcome, _ = await run(stack, last(stack, "password_reset"))
    assert outcome == Outcome.SENT
    web = await stack.browser()
    events = [
        {"event": "spam", "email": "ada@example.com", "message-id": "msg-1"},
        {"event": "opened", "email": "ada@example.com"},
    ]
    r = await web.post(HOOK, json=events, headers=AUTH)
    assert r.json()["counts"] == {"spam": 1, "ignored": 1}
    async with stack.app.state.db.sessionmaker() as db:
        status = await db.scalar(
            text("SELECT status FROM email_events WHERE template='password_reset'")
        )
    assert status == "complained"
    await web.post(HOOK, json={"event": "hard_bounce", "email": "ada@example.com"}, headers=AUTH)
    assert (await ada.get("/api/v1/me/email-status")).json()["can_resume"] is False


async def test_non_security_email_carries_one_click_unsubscribe(stack: Stack) -> None:
    ada = await stack.signup()
    await ada.post("/api/v1/auth/password/forgot", json={"email": "ada@example.com"})
    _, provider = await run(stack, last(stack, "password_reset"))
    assert provider.sent[0].headers == {}  # security email: no unsubscribe
    async with stack.app.state.db.sessionmaker() as db:
        uid = await db.scalar(text("SELECT id FROM users WHERE email = 'ada@example.com'"))
    from app.modules.email.service import queue_email

    captured: list[dict[str, Any]] = []
    async with stack.app.state.db.sessionmaker() as db:
        await queue_email(
            db,
            user_id=uid,
            to="ada@example.com",
            name="Ada",
            template="party_invite",
            priority="party",
            context={
                "name": "Ada",
                "link": "https://w/p",
                "host": "Bo",
                "title": "F",
                "when": "now",
            },
            enqueue=lambda payload, queue: captured.append(payload),
            scope="party_invites",
        )
    _, provider = await run(stack, captured[0])
    sent = provider.sent[0]
    assert sent.headers["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    url = re.fullmatch(r"<(.+)>", sent.headers["List-Unsubscribe"])
    assert url and "/api/v1/email/unsubscribe?token=" in url.group(1)
    assert "Unsubscribe" in sent.html and "Email settings" in sent.html
    # One click from the mail app (RFC 8058): a POST with no session.
    token = url.group(1).split("token=")[1]
    mail_app = await stack.browser()
    r = await mail_app.post(
        f"/api/v1/email/unsubscribe?token={token}", content=b"List-Unsubscribe=One-Click"
    )
    assert r.status_code == 200 and r.json()["unsubscribed"] == ["party_invites"]
    prefs = (await ada.get("/api/v1/me/settings")).json()["notifications"]
    assert prefs["party_invites"]["email"] is False
    assert prefs["requests"]["email"] is True


async def test_the_preference_centre_works_from_the_link_alone(stack: Stack) -> None:
    await stack.signup()
    async with stack.app.state.db.sessionmaker() as db:
        uid = await db.scalar(text("SELECT id FROM users WHERE email = 'ada@example.com'"))
    s = stack.app.state.settings
    token = links.token(s, uid, "all")
    web = await stack.browser()
    r = await web.get("/api/v1/email/preferences", params={"token": token})
    assert r.status_code == 200 and r.headers["cache-control"] == "private, no-store"
    assert r.json()["address"] == "a•••@example.com" and r.json()["scope"] == "all"
    assert set(r.json()["email"]) >= {"party_invites", "groups", "weekly_picks"}
    r = await web.put(
        "/api/v1/email/preferences", params={"token": token}, json={"email": {"groups": True}}
    )
    assert r.status_code == 200 and r.json()["email"]["groups"] is True
    r = await web.put(
        "/api/v1/email/preferences", params={"token": token}, json={"email": {"nope": True}}
    )
    assert r.status_code == 422
    # A tampered token, or another account's id under this signature, is refused.
    forged = f"{'0' * 32}{token[32:]}"
    # A short or garbled one gets the same answer, with the way out, never a validation error.
    for bad in (token[:-2] + "xx", forged, "short-token-x", "forged"):
        r = await web.get("/api/v1/email/preferences", params={"token": bad})
        assert r.status_code == 400 and r.json()["error"]["code"] == "TOKEN_INVALID"
        assert "email settings" in r.json()["error"]["message"]
    # "Unsubscribe from all" turns every category off.
    r = await web.post(f"/api/v1/email/unsubscribe?token={token}")
    assert r.status_code == 200
    assert set(r.json()["unsubscribed"]) == set(user_settings.EMAIL_CATEGORIES)
    r = await web.get("/api/v1/email/preferences", params={"token": token})
    assert not any(r.json()["email"].values())


async def test_brevos_own_unsubscribe_event_turns_email_off(stack: Stack) -> None:
    ada = await stack.signup()
    web = await stack.browser()
    r = await web.post(
        HOOK, json={"event": "unsubscribed", "email": "ada@example.com"}, headers=AUTH
    )
    assert r.json()["counts"] == {"unsubscribed": 1}
    prefs = (await ada.get("/api/v1/me/settings")).json()["notifications"]
    assert not any(c["email"] for c in prefs.values())


async def test_the_studio_shows_the_cap_admins_only(stack: Stack) -> None:
    ada = await stack.signup()
    assert (await ada.get("/api/v1/studio/email")).status_code == 403
    await grant("ada@example.com", "admin")
    await sql("UPDATE sessions SET mfa_verified_at = now()")
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    from datetime import UTC, datetime

    redis.set(quota.day_key(datetime.now(UTC)), 170)
    redis.close()
    r = await ada.get("/api/v1/studio/email")
    assert r.status_code == 200, r.text
    body = r.json()
    # Digests have 300 - 40 - 60 = 200 a day; 80% of that (160) is "near".
    assert body["sent"] == 170 and body["cap"] == 300 and body["percent"] == 57
    assert body["bulk_left"] == 30 and body["party_left"] == 90
    assert body["level"] == "near" and body["warn_percent"] == 80
    assert json.loads(json.dumps(body))["held"] == 0
