"""Monetisation over HTTP (P2, D-107 to D-113): checkout, verification from both sides
(browser and webhook), idempotency, VAT, receipts, Premium renewals, grace, cancel, the HD cap,
premiere tickets and party seats, refunds, and house ads.

Paystack is the stand-in (app/integrations/payments/stub.py), reached by the real client over
ASGI. It signs its webhooks with the test secret and delivers them to the API, as Paystack would.
"""

import base64
import json
import os
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import Settings
from app.integrations.payments import Paystack, sign
from app.integrations.payments.stub import StubState, create_stub
from app.modules.billing import prices
from tests.conftest import Browser, Stack, make_settings, sql
from tests.test_circles_api import viewer
from tests.test_playback_api import EDGE, KEYS, one, publish
from tests.test_subtitles_api import ready_cut
from tests.test_uploads_api import OKADA, TEST_BUCKET
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued

_ = (editor, queued)

API = "/api/v1"
SECRET = "sk_test_0123456789abcdef0123456789"
WEBHOOK = f"{API}/payments/paystack/webhook"


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        s3_bucket_uploads=TEST_BUCKET,
        s3_bucket_media="afterglow-test-media",
        upload_part_size=5 * 1024 * 1024,
        upload_max_bytes=40 * 1024**3,
        upload_quota_bytes=8 * 1024 * 1024,
        s3_endpoint_url=os.environ.get("TEST_S3_ENDPOINT_URL", "http://localhost:9000"),
        media_token_keys=KEYS,
        media_public_url=EDGE,
        playback_stream_limit=5,
        country_header="cf-ipcountry",
        payments_provider="paystack",
        paystack_secret_key=SECRET,
        paystack_base_url="http://paystack",
        payments_return_url="http://localhost:3000/billing/return",
        premium_monthly_price_ngn=1500,
        premium_yearly_price_ngn=15000,
        vat_rate_pct=7.5,
        billing_grace_days=3,
        ads_preroll_every_minutes=30,
    )


class Paid:
    """The stand-in, wired to the API: `deliver` False drops webhooks (the browser comes back
    first, or Paystack is slow)."""

    def __init__(self, stack: Stack) -> None:
        self.stack = stack
        self.deliver = True
        self.delivered: list[dict[str, Any]] = []
        self.state = StubState(secret=SECRET, deliver=self._deliver)
        self.http = AsyncClient(
            transport=ASGITransport(app=create_stub(self.state)), base_url="http://paystack"
        )
        stack.app.state.payments = Paystack(SECRET, "http://paystack", self.http)
        self.api = AsyncClient(transport=ASGITransport(app=stack.app), base_url="http://test")

    async def _deliver(self, body: bytes, headers: dict[str, str]) -> None:
        self.delivered.append(json.loads(body))
        if self.deliver:
            r = await self.api.post(WEBHOOK, content=body, headers=headers)
            assert r.status_code == 200, r.text

    async def pay(self, checkout: dict[str, Any], channel: str = "card", ok: bool = True) -> Any:
        """The person on Paystack's page: pays (or declines), then is sent back."""
        page = checkout["authorization_url"].removeprefix("http://paystack")
        r = await self.http.post(
            page,
            content=f"outcome={'success' if ok else 'failed'}&channel={channel}",
            headers={"content-type": "application/x-www-form-urlencoded"},
        )
        assert r.status_code == 303
        return r.headers["location"]

    async def close(self) -> None:
        await self.http.aclose()
        await self.api.aclose()


@pytest.fixture
async def paid(stack: Stack) -> Any:
    p = Paid(stack)
    yield p
    await p.close()


async def checkout(b: Browser, key: str = "k1", **body: Any) -> Any:
    return await b.post(
        f"{API}/billing/checkout",
        json=body,
        headers={"idempotency-key": key, "cf-ipcountry": "NG"},
    )


async def me(b: Browser) -> dict[str, Any]:
    r = await b.get(f"{API}/billing/me")
    assert r.status_code == 200, r.text
    return dict(r.json())


def emails(stack: Stack, template: str) -> list[dict[str, Any]]:
    return [p for p, _ in stack.outbox if p["template"] == template]


# --- Prices and VAT ---------------------------------------------------------------------------


def test_vat_is_inside_the_price_and_the_split_is_exact() -> None:
    s = prices.split(150_000, 750)
    assert (s.vat_kobo, s.net_kobo) == (10_465, 139_535)
    assert s.vat_kobo + s.net_kobo == 150_000
    for amount in (100, 101, 99_999, 1_500_000):
        for bp in (0, 500, 750, 1250):
            x = prices.split(amount, bp)
            assert x.vat_kobo + x.net_kobo == amount
            assert abs(x.vat_kobo - amount * bp / (10_000 + bp)) <= 0.5
    assert prices.naira(150_000) == "₦1,500"
    assert prices.naira(150_050) == "₦1,500.50"


async def test_offers_show_prices_with_vat_and_what_premium_gives(stack: Stack) -> None:
    guest = await stack.browser()
    r = await guest.get(f"{API}/billing/offers")
    assert r.status_code == 200
    o = r.json()
    assert o["prices_include_vat"] is True
    assert o["vat_rate_pct"] == 7.5
    assert o["premium"][0] == {
        "interval": "monthly",
        "price_kobo": 150_000,
        "vat_kobo": 10_465,
        "days": 30,
    }
    assert o["premium"][1]["price_kobo"] == 1_500_000
    assert o["renewing_channels"] == ["card"]
    assert o["one_period_channels"] == ["card", "bank_transfer", "ussd"]
    assert (o["free_max_height"], o["premium_max_height"]) == (720, 1080)


def test_payment_settings_are_checked() -> None:
    from pydantic import ValidationError

    for bad in (
        {"payments_provider": "paystack"},
        {"payments_provider": "paystack", "paystack_secret_key": "pk_test_0123456789abcdefgh"},
        {"payments_provider": "paystack", "paystack_secret_key": "sk_live_0123456789abcdefgh"},
        {"premium_max_height": 480, "free_max_height": 720},
        {"vat_rate_pct": 80},
    ):
        with pytest.raises(ValidationError):
            make_settings(**bad)


# --- Checkout and verification ------------------------------------------------------------


async def test_a_bank_transfer_buys_one_month_verified_by_the_webhook(
    stack: Stack, paid: Paid
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    assert (await me(ada))["premium"] is False
    r = await checkout(ada, item="premium_monthly", renew=False)
    assert r.status_code == 201, r.text
    c = r.json()
    assert (c["amount_kobo"], c["vat_kobo"], c["status"]) == (150_000, 10_465, "pending")
    ref = c["reference"]
    assert paid.state.txns[ref].channels == ["card", "bank_transfer", "ussd"]
    back = await paid.pay(c, channel="bank_transfer")
    assert back == f"http://localhost:3000/billing/return?trxref={ref}&reference={ref}"
    m = await me(ada)
    assert (m["premium"], m["ads"], m["max_height"]) == (True, False, 1080)
    assert m["subscription"]["renews"] is False
    assert m["payments"][0]["status"] == "success"
    assert m["payments"][0]["channel"] == "bank_transfer"
    receipts = emails(stack, "payment_receipt")
    assert len(receipts) == 1
    ctx = receipts[0]["context"]
    assert (ctx["amount"], ctx["vat"], ctx["vat_rate"], ctx["channel"]) == (
        "₦1,500",
        "₦104.65",
        "7.5%",
        "bank transfer",
    )
    # The browser comes back too: nothing happens twice.
    r = await ada.post(f"{API}/billing/verify", json={"reference": ref})
    assert r.status_code == 200
    assert r.json()["status"] == "success"
    assert len(emails(stack, "payment_receipt")) == 1
    row = await one("SELECT count(*) FROM subscriptions")
    assert row[0] == 1
    row = await one(
        "SELECT amount_kobo, vat_kobo, net_kobo, vat_rate_bp FROM payments WHERE reference = :r",
        r=ref,
    )
    assert tuple(row) == (150_000, 10_465, 139_535, 750)


async def test_the_browser_verifies_when_the_webhook_is_late(stack: Stack, paid: Paid) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    paid.deliver = False
    c = (await checkout(ada, item="premium_yearly", renew=False)).json()
    await paid.pay(c, channel="ussd")
    assert (await me(ada))["premium"] is False
    r = await ada.post(f"{API}/billing/verify", json={"reference": c["reference"]})
    assert r.json()["status"] == "success"
    m = await me(ada)
    assert m["premium"] is True
    end = datetime.fromisoformat(m["subscription"]["current_period_end"])
    assert timedelta(days=364) < end - datetime.now(UTC) <= timedelta(days=365)
    # The late webhook arrives after all: still one fulfilment.
    paid.deliver = True
    charge = next(e for e in paid.delivered if e["event"] == "charge.success")
    body = json.dumps(charge).encode()
    r = await paid.api.post(
        WEBHOOK, content=body, headers={"x-paystack-signature": sign(SECRET, body)}
    )
    assert r.json()["outcome"] == "payment_success"
    assert (await one("SELECT count(*) FROM subscriptions"))[0] == 1
    assert len(emails(stack, "payment_receipt")) == 1


async def test_a_declined_payment_grants_nothing(stack: Stack, paid: Paid) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    c = (await checkout(ada, item="premium_monthly", renew=False)).json()
    await paid.pay(c, ok=False)
    r = await ada.post(f"{API}/billing/verify", json={"reference": c["reference"]})
    assert r.json()["status"] == "failed"
    assert (await me(ada))["premium"] is False
    assert emails(stack, "payment_receipt") == []


async def test_a_payment_for_another_amount_is_never_fulfilled(stack: Stack, paid: Paid) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    c = (await checkout(ada, item="premium_monthly", renew=False)).json()
    paid.state.txns[c["reference"]].amount = 100  # paid ₦1, not ₦1,500
    await paid.pay(c)
    assert (await me(ada))["premium"] is False
    row = await one("SELECT status, failure FROM payments WHERE reference = :r", r=c["reference"])
    assert row[0] == "failed"
    assert row[1].startswith("amount mismatch")


async def test_checkout_needs_an_idempotency_key_and_repeats_its_answer(
    stack: Stack, paid: Paid
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    r = await ada.post(f"{API}/billing/checkout", json={"item": "premium_monthly"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    a = (await checkout(ada, key="same", item="premium_monthly", renew=False)).json()
    b = (await checkout(ada, key="same", item="premium_monthly", renew=False)).json()
    assert a["reference"] == b["reference"]
    assert (await one("SELECT count(*) FROM payments"))[0] == 1
    guest = await stack.browser()
    assert (await checkout(guest, item="premium_monthly")).status_code == 401
    # Someone else's reference is not theirs to verify.
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    r = await bayo.post(f"{API}/billing/verify", json={"reference": a["reference"]})
    assert r.status_code == 404


async def test_webhooks_need_the_signature_and_count_once(stack: Stack, paid: Paid) -> None:
    body = json.dumps({"event": "charge.success", "data": {"reference": "AGnope123"}}).encode()
    r = await paid.api.post(WEBHOOK, content=body, headers={"x-paystack-signature": "0" * 128})
    assert r.status_code == 401
    r = await paid.api.post(WEBHOOK, content=body)
    assert r.status_code == 401
    unknown = json.dumps({"event": "transfer.success", "data": {"id": 1}}).encode()
    headers = {"x-paystack-signature": sign(SECRET, unknown)}
    assert (await paid.api.post(WEBHOOK, content=unknown, headers=headers)).json()[
        "outcome"
    ] == "ignored"
    assert (await paid.api.post(WEBHOOK, content=unknown, headers=headers)).json()[
        "outcome"
    ] == "duplicate"


async def test_payments_off_says_so(stack: Stack) -> None:
    stack.app.state.payments = None
    ada = await viewer(stack, "ada@example.com", "Ada")
    assert (await (await stack.browser()).get(f"{API}/billing/offers")).json()["available"] is False
    r = await checkout(ada, item="premium_monthly")
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "PAYMENTS_UNAVAILABLE"


# --- Renewing Premium ---------------------------------------------------------------------


async def subscribe(stack: Stack, paid: Paid, b: Browser) -> str:
    c = (await checkout(b, key="sub", item="premium_monthly", renew=True)).json()
    assert paid.state.txns[c["reference"]].channels == ["card"]
    await paid.pay(c)
    return next(iter(paid.state.subs))


async def test_card_premium_renews_and_a_failed_renewal_has_grace(stack: Stack, paid: Paid) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    code = await subscribe(stack, paid, ada)
    m = await me(ada)
    assert m["premium"] is True
    assert m["subscription"]["renews"] is True
    first_end = datetime.fromisoformat(m["subscription"]["current_period_end"])
    assert (await one("SELECT provider_code FROM subscriptions"))[0] == code
    # Renewing while it renews is refused.
    r = await checkout(ada, key="again", item="premium_yearly", renew=True)
    assert r.json()["error"]["code"] == "ALREADY_PREMIUM"

    r = await paid.http.post(f"/_stub/subscriptions/{code}/renew", json={})
    assert r.status_code == 200
    m = await me(ada)
    assert datetime.fromisoformat(m["subscription"]["current_period_end"]) >= first_end + timedelta(
        days=29
    )
    assert [p["purpose"] for p in m["payments"]][:2] == ["premium_renewal", "premium"]
    assert len(emails(stack, "payment_receipt")) == 2

    await paid.http.post(f"/_stub/subscriptions/{code}/renew", json={"fail": True})
    m = await me(ada)
    assert m["subscription"]["status"] == "past_due"
    assert m["premium"] is True
    assert len(emails(stack, "renewal_failed")) == 1
    # Past the paid period, inside the grace days: still Premium.
    await sql(
        "UPDATE subscriptions SET current_period_end = now() - interval '1 day', "
        "grace_until = now() + interval '2 days'"
    )
    assert (await me(ada))["premium"] is True
    # Grace over: the hourly task ends it.
    await sql("UPDATE subscriptions SET grace_until = now() - interval '1 minute'")
    assert (await me(ada))["premium"] is False
    from app.core.db import Database
    from app.modules.billing import service

    database = Database(stack.app.state.settings)
    async with database.sessionmaker() as db:
        assert await service.expire(db, stack.app.state.settings) == 1
    await database.dispose()
    assert (await one("SELECT status FROM subscriptions"))[0] == "ended"


async def test_cancel_stops_renewals_and_keeps_the_paid_month(stack: Stack, paid: Paid) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    code = await subscribe(stack, paid, ada)
    r = await ada.post(f"{API}/billing/subscription/cancel")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "non_renewing"
    assert paid.state.subs[code].status == "non-renewing"
    await paid.state.drain()
    assert (await me(ada))["subscription"]["status"] == "non_renewing"
    assert (await me(ada))["premium"] is True
    audit = await one(
        "SELECT action FROM audit_logs WHERE action = 'billing.subscription_cancelled'"
    )
    assert audit is not None
    # Nothing to cancel without Premium.
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    assert (await bayo.post(f"{API}/billing/subscription/cancel")).status_code == 404


# --- The HD cap, premieres, party seats ---------------------------------------------------


async def hd_cut(editor: Browser) -> str:
    prefix = await publish(await ready_cut(editor))
    asset = prefix.split("/")[-1]
    await sql(
        "INSERT INTO renditions (id, job_id, asset_id, stage, kind, name, position, codec, status, "
        "progress, attempts, height, avg_kbps, peak_kbps, codec_string, details, is_default, "
        "finished_at) "
        "SELECT 'r_1080_' || :a, job_id, :a, 'h264', 'video', 'h264_1080p', 9, 'h264', 'done', 1, "
        "1, 1080, 4000, 5600, 'avc1.640028', '{\"plan\": {\"rung\": 1080}}'::jsonb, false, now() "
        "FROM renditions WHERE asset_id = :a LIMIT 1",
        a=asset,
    )
    return prefix


def claims(token: str) -> dict[str, Any]:
    body = token.split(".")[0]
    return dict(json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))))


async def play(b: Browser, **body: Any) -> Any:
    return await b.post(
        f"{API}/playback/{OKADA}", json=body or None, headers={"cf-ipcountry": "NG"}
    )


async def test_free_plays_to_720p_and_premium_to_1080p(
    stack: Stack, paid: Paid, editor: Browser, queued: list[str]
) -> None:
    await hd_cut(editor)
    ada = await viewer(stack, "ada@example.com", "Ada")
    s = (await play(ada)).json()
    assert claims(s["token"])["h"] == 720
    assert max(r["height"] for r in s["renditions"]) == 720
    c = (await checkout(ada, item="premium_monthly", renew=False)).json()
    await paid.pay(c)
    await sql("DELETE FROM playback_sessions")
    from redis.asyncio import Redis

    from tests.conftest import TEST_REDIS_URL

    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.flushdb()
    await redis.aclose()
    s = (await play(ada)).json()
    assert claims(s["token"])["h"] == 1080
    assert (s["max_height"], s["premium"], s["ad"]) == (1080, True, None)
    assert max(r["height"] for r in s["renditions"]) == 1080


async def set_premiere(editor: Browser, **body: Any) -> Any:
    now = datetime.now(UTC)
    payload = {
        "starts_at": (now - timedelta(hours=1)).isoformat(),
        "ends_at": (now + timedelta(days=3)).isoformat(),
        "price_kobo": 100_000,
        "access_hours": 48,
        **body,
    }
    return await editor.put(f"{API}/studio/titles/{OKADA}/premiere", json=payload)


async def test_a_premiere_plays_only_with_a_ticket(
    stack: Stack, paid: Paid, editor: Browser, queued: list[str]
) -> None:
    await publish(await ready_cut(editor))
    r = await set_premiere(editor)
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "live"
    assert r.json()["vat_kobo"] == prices.split(100_000, 750).vat_kobo
    ada = await viewer(stack, "ada@example.com", "Ada")
    r = await play(ada)
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    guest = await stack.browser()
    assert (await play(guest)).json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    access = (
        await ada.get(f"{API}/premieres/{OKADA}/access", headers={"cf-ipcountry": "NG"})
    ).json()
    assert (access["needs_ticket"], access["can_buy"]) == (True, True)

    c = (await checkout(ada, item="ticket", title=OKADA)).json()
    assert c["amount_kobo"] == 100_000
    await paid.pay(c, channel="ussd")
    assert (await play(ada)).status_code == 200
    m = await me(ada)
    assert m["tickets"][0]["title_slug"]
    t = m["tickets"][0]
    hours = (
        datetime.fromisoformat(t["ends_at"]) - datetime.fromisoformat(t["starts_at"])
    ).total_seconds() / 3600
    assert hours == 48
    assert (await checkout(ada, key="k2", item="ticket", title=OKADA)).json()["error"][
        "code"
    ] == "TICKET_HELD"
    # Premium doesn't include premieres.
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    c = (await checkout(bayo, item="premium_monthly", renew=False)).json()
    await paid.pay(c)
    assert (await play(bayo)).json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    # Tickets sold: the window can't shrink, and the premiere can't be removed.
    r = await set_premiere(editor, access_hours=24)
    assert r.json()["error"]["code"] == "PREMIERE_HAS_TICKETS"
    assert (await editor.delete(f"{API}/studio/titles/{OKADA}/premiere")).status_code == 409
    # Over: plays as usual again.
    await sql(
        "UPDATE premieres SET starts_at = now() - interval '5 days', "
        "ends_at = now() - interval '1 hour'"
    )
    assert (await play(bayo)).status_code == 200
    # Not started yet: nobody plays it.
    await sql(
        "UPDATE premieres SET starts_at = now() + interval '1 day', "
        "ends_at = now() + interval '3 days'"
    )
    assert (await play(ada)).json()["error"]["code"] == "PREMIERE_NOT_STARTED"


async def test_only_editors_set_premieres(stack: Stack, editor: Browser, queued: list[str]) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    assert (await set_premiere(ada)).status_code == 403
    r = await set_premiere(editor, ends_at=datetime(2020, 1, 1, tzinfo=UTC).isoformat())
    assert r.status_code == 422
    assert (await set_premiere(editor)).status_code == 200
    audit = await one("SELECT count(*) FROM audit_logs WHERE action = 'premiere.set'")
    assert audit[0] == 1
    assert (await editor.delete(f"{API}/studio/titles/{OKADA}/premiere")).status_code == 204


async def test_a_host_buys_seats_for_the_party(
    stack: Stack, paid: Paid, editor: Browser, queued: list[str]
) -> None:
    await publish(await ready_cut(editor))
    await set_premiere(editor)
    host = await viewer(stack, "host@example.com", "Host")
    guest1 = await viewer(stack, "one@example.com", "One")
    guest2 = await viewer(stack, "two@example.com", "Two")
    r = await host.post(f"{API}/parties", json={"title_id": OKADA}, headers={"cf-ipcountry": "NG"})
    assert r.status_code == 201, r.text
    party = r.json()
    code = party["code"]
    for g in (guest1, guest2):
        r = await g.post(
            f"{API}/parties/join",
            json={"code": code},
            headers={"idempotency-key": f"j-{id(g)}", "cf-ipcountry": "NG"},
        )
        assert r.status_code == 200, r.text
    # Only the host buys for the party.
    r = await checkout(guest1, item="party_tickets", title=OKADA, party_id=party["id"], seats=1)
    assert r.json()["error"]["code"] == "PARTY_NOT_FOUND"
    c = (
        await checkout(host, item="party_tickets", title=OKADA, party_id=party["id"], seats=2)
    ).json()
    assert c["amount_kobo"] == 200_000
    await paid.pay(c)
    access = (
        await guest1.get(
            f"{API}/premieres/{OKADA}/access?party={party['id']}", headers={"cf-ipcountry": "NG"}
        )
    ).json()
    assert access["party_seats_left"] == 2
    # A seat lets a member in, in the party only.
    assert (await play(guest1)).json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    assert (await play(guest1, party_id=party["id"])).status_code == 200
    assert (await play(guest1, party_id=party["id"])).status_code == 200  # same seat, kept
    assert (await play(host, party_id=party["id"])).status_code == 200
    r = await play(guest2, party_id=party["id"])
    assert r.json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    assert (await one("SELECT count(*) FROM premiere_tickets WHERE source = 'party'"))[0] == 2


# --- Refunds --------------------------------------------------------------------------------


async def test_editors_refund_and_the_ticket_ends(
    stack: Stack, paid: Paid, editor: Browser, queued: list[str]
) -> None:
    await publish(await ready_cut(editor))
    await set_premiere(editor)
    ada = await viewer(stack, "ada@example.com", "Ada")
    c = (await checkout(ada, item="ticket", title=OKADA)).json()
    await paid.pay(c)
    assert (await play(ada)).status_code == 200
    ledger = (await editor.get(f"{API}/studio/payments")).json()
    row = ledger["items"][0]
    assert (row["email"], row["refundable_kobo"]) == ("ada@example.com", 100_000)
    assert ledger["totals"]["gross_kobo"] == 100_000
    assert (await ada.get(f"{API}/studio/payments")).status_code == 403
    r = await editor.post(
        f"{API}/studio/payments/{row['id']}/refund",
        json={"amount_kobo": 200_000, "reason": "too much"},
    )
    assert r.json()["error"]["code"] == "REFUND_TOO_LARGE"
    r = await editor.post(
        f"{API}/studio/payments/{row['id']}/refund",
        json={"reason": "Could not stream at the premiere", "end_access": True},
    )
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "pending"
    await sql("DELETE FROM playback_sessions")
    assert (await play(ada)).json()["error"]["code"] == "PREMIERE_TICKET_REQUIRED"
    # Nothing more to refund while one is pending.
    r = await editor.post(f"{API}/studio/payments/{row['id']}/refund", json={"reason": "again"})
    assert r.json()["error"]["code"] == "REFUND_TOO_LARGE"
    rid = next(iter(paid.state.refunds))
    await paid.http.post(f"/_stub/refunds/{rid}/processed")
    p = (await editor.get(f"{API}/studio/payments")).json()["items"][0]
    assert (p["refund_state"], p["refunded_kobo"], p["refunds"][0]["status"]) == (
        "full",
        100_000,
        "processed",
    )
    assert len(emails(stack, "payment_refund")) == 1
    audit = await one("SELECT details FROM audit_logs WHERE action = 'billing.refund_requested'")
    assert audit[0]["reason"] == "Could not stream at the premiere"
    assert audit[0]["tickets"] == 1


async def test_a_refund_that_ends_premium_stays_ended(
    stack: Stack, paid: Paid, editor: Browser
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    code = await subscribe(stack, paid, ada)
    row = (await editor.get(f"{API}/studio/payments")).json()["items"][0]
    r = await editor.post(
        f"{API}/studio/payments/{row['id']}/refund",
        json={"reason": "Charged by mistake", "end_access": True},
    )
    assert r.status_code == 201, r.text
    assert paid.state.subs[code].status == "non-renewing"
    await paid.state.drain()
    # A later event about the same subscription, even one Paystack still calls active, must not
    # bring Premium back.
    paid.state.subs[code].status = "active"
    await paid.state.send(
        "invoice.update", {"subscription": paid.state.sub_json(paid.state.subs[code])}
    )
    assert (await one("SELECT outcome FROM payment_events WHERE event = 'invoice.update'"))[0] == (
        "unchanged"
    )
    m = await me(ada)
    assert (m["premium"], m["subscription"], m["max_height"]) == (False, None, 720)
    assert (await one("SELECT status FROM subscriptions"))[0] == "ended"
    email = emails(stack, "payment_receipt")[0]
    assert "/settings#membership" in json.dumps(email)


# --- House ads ------------------------------------------------------------------------------


async def make_ad(editor: Browser, placement: str = "banner", **body: Any) -> dict[str, Any]:
    r = await editor.post(
        f"{API}/studio/ads",
        json={
            "placement": placement,
            "name": "Harmattan sale",
            "sponsor": "Kola Drinks",
            "headline": "Cold and ready",
            "click_url": "https://example.com/kola",
            **body,
        },
    )
    assert r.status_code == 201, r.text
    ad = dict(r.json())
    # The sandbox conversion runs in the worker (test_episode_stills covers the sandbox);
    # here the picture is as the worker leaves it.
    await sql(
        "UPDATE ads SET image_key = :k, image_status = 'ready' WHERE id = :i",
        k=f"ads/{ad['id']}/0123456789abcdef",
        i=ad["id"],
    )
    r = await editor.patch(f"{API}/studio/ads/{ad['id']}", json={"status": "active"})
    assert r.status_code == 200, r.text
    return dict(r.json())


async def test_an_ad_needs_its_picture_and_an_https_link(
    stack: Stack, editor: Browser, queued: list[str]
) -> None:
    r = await editor.post(
        f"{API}/studio/ads",
        json={
            "placement": "banner",
            "name": "X ad",
            "sponsor": "X co",
            "click_url": "http://example.com",
        },
    )
    assert r.status_code == 422
    r = await editor.post(
        f"{API}/studio/ads",
        json={
            "placement": "preroll",
            "name": "X ad",
            "sponsor": "X co",
            "seconds": 3,
            "skip_after": 5,
        },
    )
    assert r.status_code == 422
    r = await editor.post(
        f"{API}/studio/ads", json={"placement": "banner", "name": "X ad", "sponsor": "X co"}
    )
    ad = r.json()
    r = await editor.patch(f"{API}/studio/ads/{ad['id']}", json={"status": "active"})
    assert r.json()["error"]["code"] == "AD_IMAGE_REQUIRED"
    ada = await viewer(stack, "ada@example.com", "Ada")
    assert (await ada.get(f"{API}/studio/ads")).status_code == 403
    r = await editor.post(
        f"{API}/studio/ads/{ad['id']}/image",
        json={"key": "ads/ad_ffffffffffffffff/abcdefghijklmnopqrst"},
    )
    assert r.status_code == 422


async def test_banners_go_to_the_free_tier_only_and_count_once(
    stack: Stack, paid: Paid, editor: Browser, queued: list[str]
) -> None:
    ad = await make_ad(editor)
    assert ad["images"]["1200"] == f"{EDGE}/a/ads/{ad['id']}/0123456789abcdef-1200.webp"
    ada = await viewer(stack, "ada@example.com", "Ada")
    b = (await ada.get(f"{API}/ads/banner?slot=title", headers={"cf-ipcountry": "NG"})).json()
    assert (b["id"], b["sponsor"], b["click_url"]) == (
        ad["id"],
        "Kola Drinks",
        "https://example.com/kola",
    )
    for _ in range(3):
        assert (
            await ada.post(f"{API}/ads/events", json={"token": b["token"], "event": "impression"})
        ).status_code == 204
    await ada.post(f"{API}/ads/events", json={"token": b["token"], "event": "click"})
    await ada.post(f"{API}/ads/events", json={"token": "x" * 40, "event": "click"})
    stats = (await editor.get(f"{API}/studio/ads/{ad['id']}/stats")).json()
    assert (stats[0]["impressions"], stats[0]["clicks"]) == (1, 1)
    # Kids profiles and Premium get none.
    r = await ada.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})
    await ada.post(f"{API}/profiles/{r.json()['id']}/select")
    assert (await ada.get(f"{API}/ads/banner", headers={"cf-ipcountry": "NG"})).json() is None
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    c = (await checkout(bayo, item="premium_monthly", renew=False)).json()
    await paid.pay(c)
    assert (await bayo.get(f"{API}/ads/banner", headers={"cf-ipcountry": "NG"})).json() is None
    # Territories limit an ad.
    await editor.patch(f"{API}/studio/ads/{ad['id']}", json={"territories": ["GH"]})
    chi = await viewer(stack, "chi@example.com", "Chi")
    assert (await chi.get(f"{API}/ads/banner", headers={"cf-ipcountry": "NG"})).json() is None


async def test_a_preroll_comes_with_the_start_at_most_every_half_hour(
    stack: Stack, editor: Browser, queued: list[str]
) -> None:
    await publish(await ready_cut(editor))
    ad = await make_ad(editor, placement="preroll", seconds=6, skip_after=3)
    ada = await viewer(stack, "ada@example.com", "Ada")
    s = (await play(ada)).json()
    assert s["ad"]["id"] == ad["id"]
    assert (s["ad"]["seconds"], s["ad"]["skip_after"]) == (6, 3)
    assert s["ad"]["images"]["1280"].endswith("-1280.webp")
    await sql("DELETE FROM playback_sessions")
    from redis.asyncio import Redis

    from tests.conftest import TEST_REDIS_URL

    redis = Redis.from_url(TEST_REDIS_URL)
    for key in [k async for k in redis.scan_iter("streams:*")]:
        await redis.delete(key)
    await redis.aclose()
    assert (await play(ada)).json()["ad"] is None
