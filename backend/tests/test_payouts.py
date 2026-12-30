"""Producer payouts (P3, D-114 to D-121): the Paystack Transfers stand-in, bank accounts with
their 48-hour hold, the monthly pool and premiere revenue, suspicious watch time, the reserve,
withholding, two-step runs, transfers that are never sent twice, retries, statements and the
accountant export.

Paystack is the stand-in (app/integrations/payments/stub.py), reached by the real client over
ASGI. Facts the runs read (payments, watch sessions, licence acceptances) are written straight
into the database, as earlier increments' flows leave them.
"""

import csv
import io
import json
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.integrations.payments import (
    PaymentsError,
    PaymentsRefused,
    Paystack,
    RemoteTransfer,
)
from app.integrations.payments.stub import StubState, create_stub, paystack_fee
from app.modules.payouts import runs
from app.modules.payouts.pdf import Document, text_width
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant, make_settings, sql, stub_titles
from tests.test_catalogue_studio_api import staff
from tests.test_playback_api import one

API = "/api/v1"
P = f"{API}/studio/payouts"
SECRET = "sk_test_0123456789abcdef0123456789"
WEBHOOK = f"{API}/payments/paystack/webhook"
LAGOS = ZoneInfo("Africa/Lagos")


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        payments_provider="paystack",
        paystack_secret_key=SECRET,
        paystack_base_url="http://paystack",
        payments_return_url="http://localhost:3000/billing/return",
        vat_rate_pct=7.5,
        payout_reserve_pct=10,
        payout_reserve_days=60,
        payout_minimum_ngn=5000,
        payout_withholding_pct=0,
        payout_account_hold_hours=48,
        payout_transfer_attempts=3,
    )


class Wire:
    """The stand-in wired to the API; transfers the API queues are collected, not sent."""

    def __init__(self, stack: Stack) -> None:
        self.stack = stack
        self.state = StubState(secret=SECRET, deliver=self._deliver)
        self.http = AsyncClient(
            transport=ASGITransport(app=create_stub(self.state)), base_url="http://paystack"
        )
        self.client = Paystack(SECRET, "http://paystack", self.http)
        stack.app.state.payments = self.client
        self.queued: list[str] = []
        stack.app.state.payout_queue = self.queued.append
        self.api = AsyncClient(transport=ASGITransport(app=stack.app), base_url="http://test")
        self.deliver = True

    async def _deliver(self, body: bytes, headers: dict[str, str]) -> None:
        if self.deliver:
            r = await self.api.post(WEBHOOK, content=body, headers=headers)
            assert r.status_code == 200, r.text

    async def settle(self, reference: str, outcome: str) -> None:
        r = await self.http.post(f"/_stub/transfers/{reference}/{outcome}")
        assert r.status_code == 200, r.text

    async def close(self) -> None:
        await self.http.aclose()
        await self.api.aclose()


@pytest.fixture
async def wire(stack: Stack) -> Any:
    w = Wire(stack)
    yield w
    await w.close()


def last_month(settings: Settings) -> date:
    m = runs.current_month(settings)
    return date(m.year - 1, 12, 1) if m.month == 1 else date(m.year, m.month - 1, 1)


def mid(month: date, day: int = 15, hour: int = 12) -> datetime:
    return datetime(month.year, month.month, day, hour, tzinfo=LAGOS).astimezone(UTC)


async def raw(statement: str, **params: object) -> None:
    """Writes facts with foreign keys unchecked (a session needs no real upload here)."""
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(text("SET LOCAL session_replication_role = replica"))
        await conn.execute(text(statement), params)
    await engine.dispose()


async def user_id(email: str) -> uuid.UUID:
    row = await one("SELECT id FROM users WHERE email = :e", e=email)
    return uuid.UUID(str(row[0]))


async def accept(
    email: str,
    title_id: str,
    bp: int,
    *,
    licensor: str = "Ada Films",
    accepted_at: datetime | None = None,
    effective: date | None = None,
) -> None:
    at = accepted_at or datetime(2025, 1, 1, tzinfo=UTC)
    await sql(
        "INSERT INTO licence_acceptances (title_id, user_id, agreement_version, placeholder, "
        "text, text_sha256, licensor, signer_name, signer_capacity, territory_mode, territories, "
        "term_years, downloads, clips, guest_playback, translation, music_basis, music_tracks, "
        "cast_consent, minors, guardian_consent, ip, user_agent, revenue_share_bp, "
        "revenue_effective_from, accepted_at) VALUES (:t, (SELECT id FROM users WHERE email = :e), "
        "'v1', true, 'x', repeat('0', 64), :lic, 'Ada', 'Director', 'worldwide', '[]', 2, false, "
        "false, false, false, 'original', '[]', true, false, false, '127.0.0.1', '', :bp, :eff, "
        ":at)",
        t=title_id,
        e=email,
        lic=licensor,
        bp=bp,
        eff=effective or at.date(),
        at=at,
    )


async def watch(
    title_id: str,
    seconds: float,
    at: datetime,
    *,
    email: str | None = None,
    automated: bool = False,
    network: str | None = None,
) -> str:
    sid = uuid.uuid4().hex
    await raw(
        "INSERT INTO playback_sessions (id, key_hash, user_id, title_id, asset_id, territory, "
        "device, last_seen_at, started_at, qoe_seq, played_seconds, rebuffer_seconds, "
        "rebuffer_count, bits_played, error_count, credited_seconds, threshold_seconds, "
        "watched_mask, qualified_at, network_hash, automated) VALUES (:id, 'k', "
        "(SELECT id FROM users WHERE email = :e), :t, 'asset', 'NG', 'Chrome on Android', :at, "
        ":at, 0, :s, 0, 0, 0, 0, :s, 60, 0, :at, :n, :auto)",
        id=sid,
        e=email,
        t=title_id,
        at=at,
        s=seconds,
        n=network,
        auto=automated,
    )
    return sid


async def pay(
    purpose: str,
    net: int,
    fees: int,
    at: datetime,
    *,
    interval: str | None = "monthly",
    title_id: str | None = None,
) -> str:
    """A settled payment; `net` is after VAT (VAT is 7.5 % on top here)."""
    vat = net * 75 // 1000
    ref = f"T{uuid.uuid4().hex[:12]}"
    await raw(
        "INSERT INTO payments (reference, purpose, status, renews, interval, title_id, "
        "amount_kobo, vat_rate_bp, vat_kobo, net_kobo, fees_kobo, currency, provider, "
        "refund_state, refunded_kobo, paid_at) VALUES (:r, :p, 'success', false, :i, :t, :a, "
        "750, :v, :n, :f, 'NGN', 'paystack', 'none', 0, :at)",
        r=ref,
        p=purpose,
        i=interval if purpose.startswith("premium") else None,
        t=title_id,
        a=net + vat,
        v=vat,
        n=net,
        f=fees,
        at=at,
    )
    return ref


async def refund(reference: str, amount: int, at: datetime) -> None:
    await raw(
        "INSERT INTO refunds (payment_id, amount_kobo, reason, end_access, status, processed_at) "
        "SELECT id, :a, 'test', false, 'processed', :at FROM payments WHERE reference = :r",
        a=amount,
        at=at,
        r=reference,
    )


async def producer(stack: Stack, email: str, name: str = "Pro") -> Browser:
    b = await stack.signup(email, name)
    await grant(email, "creator")
    return b


async def add_account(b: Browser, number: str = "0123456789", password: str = "") -> Any:
    from tests.conftest import PASSWORD

    r = await b.post(f"{P}/account/resolve", json={"bank_code": "058", "account_number": number})
    assert r.status_code == 200, r.text
    r = await b.post(
        f"{P}/account/confirm", json={"token": r.json()["token"], "password": password or PASSWORD}
    )
    assert r.status_code == 201, r.text
    return r.json()


def emails(stack: Stack, template: str) -> list[dict[str, Any]]:
    return [p for p, _ in stack.outbox if p["template"] == template]


async def prepare(admin: Browser, month: date) -> dict[str, Any]:
    r = await admin.post(f"{P}/runs", json={"month": f"{month:%Y-%m}"})
    assert r.status_code == 201, r.text
    return dict(r.json())


def line_of(run: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(x for x in run["lines"] if x["producer_name"] == name)
    return found


# --- The stand-in and the client --------------------------------------------------------------


async def test_the_transfers_stand_in_answers_as_paystack(wire: Wire) -> None:
    c = wire.client
    assert {b.code for b in await c.banks()} >= {"058", "044"}
    assert await c.resolve_account("0123456789", "058") == "STAND-IN ACCOUNT 6789"
    with pytest.raises(PaymentsRefused):
        await c.resolve_account("0123450000", "058")
    with pytest.raises(PaymentsRefused):
        await c.resolve_account("12345", "058")
    rcp = await c.create_recipient(name="Ada", account_number="0123456789", bank_code="058")
    assert rcp.code.startswith("RCP_") and rcp.bank_name == "Guaranty Trust Bank"
    ref = "agpay-test-0001-1"
    t = await c.transfer(amount=500_000, recipient=rcp.code, reference=ref, reason="Earnings")
    assert (t.status, t.amount) == ("pending", 500_000)
    # Paystack refuses a reference it has seen: the second call moves no money.
    with pytest.raises(PaymentsRefused):
        await c.transfer(amount=500_000, recipient=rcp.code, reference=ref, reason="Earnings")
    assert len(wire.state.transfers) == 1
    assert (await c.verify_transfer(ref)).status == "pending"
    with pytest.raises(PaymentsRefused) as missing:
        await c.verify_transfer("agpay-never-sent-1")
    assert missing.value.status_code == 404
    # A charge's verify answer carries Paystack's fee (D-121).
    assert paystack_fee(150_000) == 2_250
    assert paystack_fee(250_000) == 13_750
    assert paystack_fee(100_000_000) == 200_000


def test_the_pdf_writer_makes_a_well_formed_file() -> None:
    doc = Document(title="Statement (test)")
    page = doc.page()
    page.text(48, 60, "Earnings for Àdá — ₦ is not in the font", 12, bold=True)
    page.text(500, 80, "NGN 1,234.50", 10, align="right")
    page.rule(48, 90, 540)
    pdf = doc.render()
    assert pdf.startswith(b"%PDF-1.4") and pdf.rstrip().endswith(b"%%EOF")
    # The cross-reference offsets point at each object.
    xref = int(pdf.rsplit(b"startxref\n", 1)[1].split(b"\n")[0])
    assert pdf[xref:].startswith(b"xref")
    offsets = [int(line[:10]) for line in pdf[xref:].split(b"\n")[3:] if line.endswith(b" n ")]
    for number, offset in enumerate(offsets, start=1):
        assert pdf[offset:].startswith(b"%d 0 obj" % number)
    assert b"\\(test\\)" in pdf
    assert text_width("NGN", 10) == pytest.approx((722 + 778 + 722) / 100)


# --- Bank accounts ----------------------------------------------------------------------------


async def test_a_producer_adds_a_verified_account_and_a_change_waits_48_hours(
    stack: Stack, wire: Wire
) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await viewer.post(
        f"{P}/account/resolve", json={"bank_code": "058", "account_number": "0123456789"}
    )
    assert r.status_code == 403
    pro = await producer(stack, "pro@example.com")
    assert (await pro.get(f"{P}/banks")).status_code == 200
    bad = await pro.post(
        f"{P}/account/resolve", json={"bank_code": "058", "account_number": "0123450000"}
    )
    assert bad.json()["error"]["code"] == "PAYOUT_ACCOUNT_UNRESOLVED"
    # The name comes back from Paystack; nothing is saved until it is confirmed.
    r = await pro.post(
        f"{P}/account/resolve", json={"bank_code": "058", "account_number": "0123456789"}
    )
    assert r.json()["account_name"] == "STAND-IN ACCOUNT 6789" and r.json()["last4"] == "6789"
    assert (await pro.get(f"{P}/me")).json()["account"] is None
    wrong = await pro.post(
        f"{P}/account/confirm", json={"token": r.json()["token"], "password": "nope-nope"}
    )
    assert wrong.status_code == 422
    # A wrong password spends the token: look the account up again.
    again = await pro.post(
        f"{P}/account/confirm", json={"token": r.json()["token"], "password": "x" * 8}
    )
    assert again.json()["error"]["code"] == "PAYOUT_RESOLVE_EXPIRED"
    first = await add_account(pro)
    assert first["status"] == "active" and first["hold_until"] is None
    stored = await one(
        "SELECT account_number_enc FROM payout_accounts WHERE id = :i", i=first["id"]
    )
    assert "0123456789" not in stored[0]
    assert len(emails(stack, "payout_account_changed")) == 1
    assert emails(stack, "payout_account_changed")[0]["priority"] == "security"
    # A change: a new verification, a 48-hour hold, an alert, and the old account stays.
    change = await add_account(pro, "0987654321")
    assert change["status"] == "pending"
    hold = datetime.fromisoformat(change["hold_until"])
    assert timedelta(hours=47, minutes=59) < hold - datetime.now(UTC) <= timedelta(hours=48)
    me = (await pro.get(f"{P}/me")).json()
    assert me["account"]["last4"] == "6789" and me["pending"]["last4"] == "4321"
    assert len(emails(stack, "payout_account_changed")) == 2
    # The producer can cancel it.
    assert (await pro.delete(f"{P}/account/pending")).status_code == 204
    assert (await pro.get(f"{P}/me")).json()["pending"] is None
    # Another change, and once the hold has passed it replaces the old account.
    change = await add_account(pro, "0987654321")
    await sql(
        "UPDATE payout_accounts SET hold_until = now() - interval '1 minute' WHERE id = :i",
        i=change["id"],
    )
    me = (await pro.get(f"{P}/me")).json()
    assert me["account"]["last4"] == "4321" and me["pending"] is None
    statuses = await one(
        "SELECT array_agg(status ORDER BY created_at) FROM payout_accounts WHERE user_id = :u",
        u=await user_id("pro@example.com"),
    )
    assert statuses[0] == ["replaced", "cancelled", "active"]
    actions = await one(
        "SELECT array_agg(action ORDER BY created_at) FROM audit_logs "
        "WHERE action LIKE 'payouts.account%'"
    )
    assert actions[0] == [
        "payouts.account_added",
        "payouts.account_change_requested",
        "payouts.account_change_cancelled",
        "payouts.account_change_requested",
        "payouts.account_activated",
    ]


# --- The pool ---------------------------------------------------------------------------------


async def setup_month(stack: Stack, settings: Settings) -> tuple[date, Browser, Browser, Browser]:
    month = last_month(settings)
    await stub_titles("t-ada", "t-bo", "t-house")
    ada = await producer(stack, "ada@example.com", "Ada")
    bo = await producer(stack, "bo@example.com", "Bo")
    await accept("ada@example.com", "t-ada", 6000, licensor="Ada Films")
    await accept("bo@example.com", "t-bo", 5000, licensor="Bo Pictures")
    admin = await staff(stack, "admin@example.com", "admin")
    return month, ada, bo, admin


async def test_the_pool_is_split_by_qualified_watch_time_at_each_share(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, ada, bo, admin = await setup_month(stack, settings)
    # Revenue: two monthly payments, a yearly one paid this month (a twelfth counts, plus the
    # remainder), sponsor revenue, and a refund processed this month.
    await pay("premium", 1_000_000, 20_000, mid(month, 3))
    await pay("premium_renewal", 1_000_000, 20_000, mid(month, 9))
    await pay("premium", 1_200_005, 12_001, mid(month, 5), interval="yearly")
    renewal = await pay("premium", 500_000, 10_000, mid(month, 10))
    await refund(renewal, 537_500, mid(month, 20))  # all of it: its net is 500_000
    r = await admin.post(
        f"{P}/ad-revenue",
        json={"month": f"{month:%Y-%m}", "sponsor": "Kola Drinks", "amount_ngn": 10750},
    )
    assert r.status_code == 201, r.text
    assert (r.json()["vat_kobo"], r.json()["net_kobo"]) == (75_000, 1_000_000)
    # A payment outside the month doesn't count.
    await pay("premium", 9_999_900, 0, mid(month, 1) - timedelta(days=3))
    # Watch time: Ada 3000 s, Bo 1000 s, the platform's own title 1000 s.
    await watch("t-ada", 2000, mid(month, 4))
    await watch("t-ada", 1000, mid(month, 6))
    await watch("t-bo", 1000, mid(month, 7))
    await watch("t-house", 1000, mid(month, 8))

    run = await prepare(admin, month)
    f = run["figures"]
    yearly_part = 1_200_005 // 12 + 1_200_005 % 12
    assert f["subscriptions_kobo"] == 2_000_000 + 500_000 + yearly_part
    assert f["subscription_fees_kobo"] == 40_000 + 10_000 + 12_001 // 12 + 12_001 % 12
    assert f["ads_kobo"] == 1_000_000 and f["refunds_kobo"] == 500_000
    pool = f["subscriptions_kobo"] + f["ads_kobo"] - f["refunds_kobo"]
    fees = f["subscription_fees_kobo"]
    assert f["pool_kobo"] == pool - fees
    a = line_of(run, "Ada")
    (e,) = a["earnings"]
    assert (e["kind"], e["views"], e["qualified_minutes"]) == ("pool", 2, 50.0)
    assert e["gross_kobo"] == pool * 3 // 5 and e["fees_kobo"] == fees * 3 // 5
    assert e["share_kobo"] == (e["gross_kobo"] - e["fees_kobo"]) * 6000 // 10_000
    b = line_of(run, "Bo")
    assert b["earnings"][0]["share_kobo"] == (pool // 5 - fees // 5) * 5000 // 10_000
    # The platform title's slice is not shared out to the producers.
    assert f["platform_seconds"] == 1000
    # Reserve 10 %, nothing withheld (rate 0 here), and no account yet: carried over.
    assert a["reserve_kobo"] == a["earnings_kobo"] // 10
    assert a["payable_kobo"] == a["earnings_kobo"] - a["reserve_kobo"]
    assert a["status"] == "no_account"
    # Producers can't see runs.
    assert (await ada.get(f"{P}/runs")).status_code == 403
    assert (await ada.post(f"{P}/runs", json={"month": f"{month:%Y-%m}"})).status_code == 403
    _ = bo


async def test_premiere_tickets_go_to_the_titles_producer_and_premiere_watch_time_stays_out(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, _ada, _bo, admin = await setup_month(stack, settings)
    await sql(
        "INSERT INTO premieres (title_id, starts_at, ends_at, price_kobo, access_hours) "
        "VALUES ('t-ada', :s, :e, 100000, 48)",
        s=mid(month, 10, 0),
        e=mid(month, 12, 0),
    )
    t1 = await pay("ticket", 93_023, 1_500, mid(month, 9), title_id="t-ada")
    await pay("party_tickets", 279_069, 4_200, mid(month, 10), title_id="t-ada")
    await refund(t1, 50_000, mid(month, 11))  # half: 46_511 of its net
    await pay("premium", 1_000_000, 0, mid(month, 3))
    await watch("t-ada", 4000, mid(month, 11))  # inside the premiere window
    await watch("t-ada", 1000, mid(month, 14))
    await watch("t-bo", 1000, mid(month, 14))
    run = await prepare(admin, month)
    a = line_of(run, "Ada")
    pool_row = next(e for e in a["earnings"] if e["kind"] == "pool")
    prem = next(e for e in a["earnings"] if e["kind"] == "premiere")
    # The pool splits 1000 s against 1000 s: the window's 4000 s is left out.
    assert pool_row["gross_kobo"] == 500_000 and pool_row["qualified_minutes"] == pytest.approx(
        16.7
    )
    assert prem["views"] == 2 and prem["qualified_minutes"] == pytest.approx(66.7)
    gross = 93_023 + 279_069 - 50_000 * 93_023 // 100_000
    assert prem["gross_kobo"] == gross and prem["fees_kobo"] == 5_700
    assert prem["share_kobo"] == (gross - 5_700) * 6000 // 10_000


async def test_watch_before_the_acceptance_or_its_start_date_stays_with_the_platform(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month = last_month(settings)
    await stub_titles("t-late", "t-bo")
    await producer(stack, "late@example.com", "Late")
    await producer(stack, "bo@example.com", "Bo")
    await accept(
        "late@example.com",
        "t-late",
        6000,
        accepted_at=mid(month, 1),
        effective=date(month.year, month.month, 20),
    )
    await accept("bo@example.com", "t-bo", 5000)
    admin = await staff(stack, "admin@example.com", "admin")
    await pay("premium", 1_000_000, 0, mid(month, 3))
    await watch("t-late", 1000, mid(month, 10))  # before its start date
    await watch("t-late", 1000, mid(month, 25))
    await watch("t-bo", 2000, mid(month, 25))
    run = await prepare(admin, month)
    late = line_of(run, "Late")["earnings"][0]
    assert late["qualified_minutes"] == pytest.approx(16.7) and late["gross_kobo"] == 250_000
    assert run["figures"]["platform_seconds"] == 1000


# --- Suspicious watch time --------------------------------------------------------------------


async def test_suspicious_watch_time_is_left_out_and_shown_as_excluded(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, _ada, _bo, admin = await setup_month(stack, settings)
    await pay("premium", 1_000_000, 0, mid(month, 2))
    await stack.signup("fan@example.com", "Fan")
    await stack.signup("bot@example.com", "Bot")
    await stack.signup("binge@example.com", "Binge")
    await watch("t-bo", 1000, mid(month, 3), email="fan@example.com")
    # Six views of one title by one account in a day: the sixth is flagged.
    for i in range(6):
        await watch("t-ada", 100, mid(month, 4, 9 + i), email="fan@example.com")
    # A headless browser.
    await watch("t-ada", 500, mid(month, 5), email="fan@example.com", automated=True)
    # An account credited 17 hours in a day: all of that day.
    for i in range(3):
        await watch("t-ada", 6 * 3600 - 1200, mid(month, 6, 8 + i), email="binge@example.com")
    # A blocked account.
    bot_session = await watch("t-ada", 700, mid(month, 7), email="bot@example.com")
    r = await admin.post(
        f"{P}/blocklist",
        json={"user_id": str(await user_id("bot@example.com")), "reason": "Bought views"},
    )
    assert r.status_code == 201
    # More accounts than allowed qualifying one title from one network in a day.
    settings.fraud_max_accounts_per_network = 3
    for i in range(4):
        await stack.signup(f"net{i}@example.com", f"Net {i}")
        await watch("t-bo", 60, mid(month, 8), email=f"net{i}@example.com", network="abcd")

    run = await prepare(admin, month)
    flags = (await admin.get(f"{P}/flags", params={"month": f"{month:%Y-%m}"})).json()
    reasons: dict[str, int] = {}
    for f in flags:
        reasons[f["reason"]] = reasons.get(f["reason"], 0) + 1
    assert reasons == {
        "repeat_views": 1,
        "automation": 1,
        "account_hours": 3,
        "blocked_account": 1,
        "shared_network": 4,
    }
    ada = line_of(run, "Ada")["earnings"][0]
    assert ada["views"] == 5 and ada["qualified_minutes"] == pytest.approx(500 / 60, abs=0.05)
    excluded = 100 + 500 + 3 * (6 * 3600 - 1200) + 700
    assert ada["excluded_minutes"] == pytest.approx(excluded / 60, abs=0.05)
    bo = line_of(run, "Bo")["earnings"][0]
    assert bo["views"] == 1 and bo["excluded_minutes"] == pytest.approx(4.0)
    # An admin clears one flag; preparing again keeps it cleared and counts the session.
    r = await admin.post(
        f"{P}/flags/{bot_session}/blocked_account/clear",
        json={"note": "Refunded buyer, real viewer"},
    )
    assert r.status_code == 200
    # A manual flag on a session the rules passed.
    fan = await one(
        "SELECT id FROM playback_sessions WHERE title_id = 't-bo' AND network_hash IS NULL"
    )
    assert (
        await admin.post(f"{P}/flags", json={"session_id": fan[0], "note": "Reported click farm"})
    ).status_code == 201
    run = await prepare(admin, month)
    ada = line_of(run, "Ada")["earnings"][0]
    assert ada["views"] == 6
    bo = line_of(run, "Bo")["earnings"][0]
    assert bo["views"] == 0
    logged = await one(
        "SELECT count(*) FROM audit_logs WHERE action IN ('payouts.watch_flag_cleared', "
        "'payouts.watch_flagged', 'payouts.account_blocked')"
    )
    assert logged[0] == 3
    # The excluded minutes are on the producer's statement.
    run_id = run["id"]
    detail = (await admin.get(f"{P}/runs/{run_id}")).json()
    assert line_of(detail, "Ada")["earnings"][0]["excluded_minutes"] > 0


# --- Runs, transfers and the ledger -------------------------------------------------------------


async def paying_month(stack: Stack, settings: Settings) -> tuple[date, Browser, Browser, Browser]:
    month, ada, bo, admin = await setup_month(stack, settings)
    await add_account(ada)
    await pay("premium", 4_000_000, 60_000, mid(month, 2))
    await watch("t-ada", 3000, mid(month, 4))
    await watch("t-bo", 1000, mid(month, 4))
    return month, ada, bo, admin


async def test_a_run_is_prepared_reviewed_and_approved_and_pays_once(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, ada, bo, admin = await paying_month(stack, settings)
    # A month that hasn't ended can't be paid.
    this = runs.current_month(settings)
    r = await admin.post(f"{P}/runs", json={"month": f"{this:%Y-%m}"})
    assert r.json()["error"]["code"] == "PAYOUT_MONTH_OPEN"
    run = await prepare(admin, month)
    a, b = line_of(run, "Ada"), line_of(run, "Bo")
    share = (4_000_000 - 60_000) * 3 // 4 * 6000 // 10_000
    assert a["earnings_kobo"] == share and a["status"] == "pay"
    assert a["account_name"] == "STAND-IN ACCOUNT 6789" and a["name_differs"] is True
    # Bo's share is ₦4,925 less the reserve: under the ₦5,000 minimum, so it rolls over.
    assert b["status"] == "no_account"
    # Preparing again replaces the draft (a new digest when anything changed).
    again = await prepare(admin, month)
    assert again["id"] != run["id"] and again["digest"] == run["digest"]
    # Approval names the digest reviewed.
    r = await admin.post(f"{P}/runs/{again['id']}/approve", json={"digest": "0" * 64})
    assert r.json()["error"]["code"] == "PAYOUT_RUN_CHANGED"
    r = await admin.post(f"{P}/runs/{again['id']}/approve", json={"digest": again["digest"]})
    assert r.status_code == 200, r.text
    done = r.json()
    assert done["status"] == "approved" and done["paying"] == 1
    (t,) = line_of(done, "Ada")["transfers"]
    assert (
        t["status"] == "queued"
        and t["reference"]
        == f"agpay-{month:%Y%m}-{line_of(done, 'Ada')['id'].replace('-', '')[:16]}-1"
    )
    assert wire.queued == [t["id"]]
    # The ledger: earning, reserve held for 60 days, payout.
    rows = await one(
        "SELECT array_agg(kind || ':' || amount_kobo) FROM producer_ledger WHERE producer_id = :u",
        u=await user_id("ada@example.com"),
    )
    reserve = share // 10
    assert sorted(rows[0]) == sorted(
        [f"earning:{share}", f"reserve_held:{-reserve}", f"payout:{-(share - reserve)}"]
    )
    # Approved months can't be prepared or approved again.
    assert (await admin.post(f"{P}/runs", json={"month": f"{month:%Y-%m}"})).json()["error"][
        "code"
    ] == "PAYOUT_RUN_APPROVED"
    assert (
        await admin.post(f"{P}/runs/{again['id']}/approve", json={"digest": again["digest"]})
    ).json()["error"]["code"] == "PAYOUT_RUN_NOT_DRAFT"

    # The worker sends it; Paystack queues it, then reports success by webhook.
    from app.modules.payouts import transfers

    async with stack.app.state.db.sessionmaker() as db:
        sent = await transfers.send(
            db,
            settings,
            wire.client,
            stack.app.state.email_enqueue,
            wire.queued.append,
            uuid.UUID(t["id"]),
        )
    assert sent == "pending"
    assert wire.state.transfers[t["reference"]]["amount"] == share - reserve
    # Sending again (a duplicate task) moves no money.
    async with stack.app.state.db.sessionmaker() as db:
        assert (
            await transfers.send(
                db,
                settings,
                wire.client,
                stack.app.state.email_enqueue,
                wire.queued.append,
                uuid.UUID(t["id"]),
            )
            == "pending"
        )
    assert len(wire.state.transfers) == 1
    await wire.settle(t["reference"], "success")
    detail = (await admin.get(f"{P}/runs/{done['id']}")).json()
    assert line_of(detail, "Ada")["transfers"][0]["status"] == "success"
    (sent_email,) = emails(stack, "payout_sent")
    assert sent_email["context"]["reference"] == t["reference"]
    # The producer's balance is now just the reserve still held, and the statement lists it.
    me = (await ada.get(f"{P}/me")).json()
    assert me["balance_kobo"] == 0 and me["reserve_held_kobo"] == reserve
    (row,) = me["statements"]
    assert row["transfer_status"] == "success" and row["payable_kobo"] == share - reserve
    actions = await one(
        "SELECT array_agg(DISTINCT action) FROM audit_logs WHERE action LIKE 'payouts.%'"
    )
    assert {
        "payouts.run_prepared",
        "payouts.run_approved",
        "payouts.transfer_sent",
        "payouts.transfer_succeeded",
    } <= set(actions[0])
    _ = bo


async def test_a_failed_transfer_is_retried_and_then_returned_to_the_balance(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    from app.modules.payouts import transfers

    month, ada, _bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    done = (
        await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    ).json()
    payable = line_of(done, "Ada")["payable_kobo"]
    refs = []
    for attempt in (1, 2, 3):
        tid = wire.queued[-1]
        async with stack.app.state.db.sessionmaker() as db:
            assert (
                await transfers.send(
                    db,
                    settings,
                    wire.client,
                    stack.app.state.email_enqueue,
                    wire.queued.append,
                    uuid.UUID(tid),
                )
                == "pending"
            )
        ref = (await one("SELECT reference FROM payout_transfers WHERE id = :i", i=tid))[0]
        assert ref.endswith(f"-{attempt}")
        refs.append(ref)
        await wire.settle(ref, "failed")
    # Three attempts, then the amount goes back to the producer's balance.
    assert len(wire.queued) == 3
    statuses = await one("SELECT array_agg(status ORDER BY attempt) FROM payout_transfers")
    assert statuses[0] == ["failed", "failed", "failed"]
    me = (await ada.get(f"{P}/me")).json()
    assert me["balance_kobo"] == payable
    assert len(emails(stack, "payout_failed")) == 1
    # The next month's run pays it, with the account's balance brought forward.
    await sql("UPDATE payout_runs SET month = month - interval '1 month'")
    nxt = await prepare(admin, month)
    assert line_of(nxt, "Ada")["carried_kobo"] == payable


async def test_a_lost_answer_is_read_back_before_anything_is_sent_again(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    from app.modules.payouts import transfers

    class LostAnswer(Paystack):
        """Paystack takes the transfer, but the answer never arrives."""

        async def transfer(self, **kw: Any) -> RemoteTransfer:
            await super().transfer(**kw)
            raise PaymentsError("timed out")

    month, _ada, _bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    tid = uuid.UUID(wire.queued[0])
    lossy = LostAnswer(SECRET, "http://paystack", wire.http)
    async with stack.app.state.db.sessionmaker() as db:
        assert (
            await transfers.send(
                db, settings, lossy, stack.app.state.email_enqueue, wire.queued.append, tid
            )
            == "unknown"
        )
    assert (await one("SELECT status FROM payout_transfers WHERE id = :i", i=tid))[0] == "unknown"
    # Trying again reads it back by reference: still one transfer, now pending.
    async with stack.app.state.db.sessionmaker() as db:
        assert (
            await transfers.send(
                db, settings, wire.client, stack.app.state.email_enqueue, wire.queued.append, tid
            )
            == "pending"
        )
    assert len(wire.state.transfers) == 1


async def test_reserves_are_released_after_60_days_and_paid_with_the_next_run(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    from app.modules.payouts import transfers

    month, ada, _bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    done = (
        await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    ).json()
    reserve = line_of(done, "Ada")["reserve_kobo"]
    due = await one("SELECT release_at - now() FROM producer_ledger WHERE kind = 'reserve_held'")
    assert timedelta(days=59, hours=23) < due[0] <= timedelta(days=60)
    await sql(
        "UPDATE producer_ledger SET release_at = now() - interval '1 minute' "
        "WHERE kind = 'reserve_held' AND producer_id = :u",
        u=await user_id("ada@example.com"),
    )
    async with stack.app.state.db.sessionmaker() as db:
        out = await transfers.tick(
            db, settings, wire.client, stack.app.state.email_enqueue, wire.queued.append
        )
    assert out["reserves"] == 1
    me = (await ada.get(f"{P}/me")).json()
    assert me["reserve_held_kobo"] == 0
    # The first transfer is still in flight, so the balance shows only the released reserve.
    assert me["balance_kobo"] == reserve
    assert (await one("SELECT count(*) FROM audit_logs WHERE action = 'payouts.reserve_released'"))[
        0
    ] == 1


async def test_withholding_two_admins_and_holds_on_a_changed_account(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    settings.payout_withholding_pct = 5
    settings.payouts_two_person = True
    month, ada, _bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    a = line_of(run, "Ada")
    assert a["withholding_kobo"] == a["earnings_kobo"] * 500 // 10_000
    assert a["reserve_kobo"] == (a["earnings_kobo"] - a["withholding_kobo"]) // 10
    assert run["figures"]["withholding_pct"] == 5
    r = await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    assert r.json()["error"]["code"] == "PAYOUT_SECOND_ADMIN"
    # Before a second admin approves, the producer changes their account: payouts wait.
    await add_account(ada, "0987654321")
    second = await staff(stack, "admin2@example.com", "admin")
    r = await second.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    assert r.status_code == 200, r.text
    assert line_of(r.json(), "Ada")["status"] == "account_on_hold"
    assert wire.queued == []
    me = (await ada.get(f"{P}/me")).json()
    assert me["balance_kobo"] == a["payable_kobo"]


async def test_a_month_of_refunds_carries_its_shortfall_into_the_next_pool(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, _ada, _bo, admin = await setup_month(stack, settings)
    before = (
        date(month.year - 1, 12, 1) if month.month == 1 else date(month.year, month.month - 1, 1)
    )
    old = await pay("premium", 2_000_000, 0, mid(before, 3))
    await refund(old, 2_150_000, mid(before, 20))
    await watch("t-ada", 1000, mid(before, 4))
    first = await prepare(admin, before)
    # Its own payment and refund cancel out; nothing to share and nothing carried.
    assert first["figures"]["pool_kobo"] == 0 and first["figures"]["carried_out_kobo"] == 0
    await admin.delete(f"{P}/runs/{first['id']}")
    # Now the payment was in an earlier, already-paid month: the refund leaves a shortfall.
    await sql(
        "UPDATE payments SET paid_at = paid_at - interval '40 days' WHERE reference = :r", r=old
    )
    first = await prepare(admin, before)
    assert first["figures"]["carried_out_kobo"] == -2_000_000
    r = await admin.post(f"{P}/runs/{first['id']}/approve", json={"digest": first["digest"]})
    assert r.status_code == 200
    await pay("premium", 3_000_000, 0, mid(month, 3))
    await watch("t-ada", 1000, mid(month, 4))
    nxt = await prepare(admin, month)
    assert nxt["figures"]["carried_in_kobo"] == -2_000_000
    assert nxt["figures"]["pool_kobo"] == 1_000_000
    assert line_of(nxt, "Ada")["earnings"][0]["gross_kobo"] == 1_000_000


# --- Statements and export ------------------------------------------------------------------------


async def test_statements_download_as_csv_and_pdf_for_their_producer_only(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, ada, bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    line = line_of(run, "Ada")["id"]
    # A draft's statement is for admins only.
    assert (await ada.get(f"{P}/statements/{line}.csv")).status_code == 404
    assert (await admin.get(f"{P}/statements/{line}.pdf")).status_code == 200
    await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    r = await ada.get(f"{P}/statements/{line}.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    rows = list(csv.reader(io.StringIO(r.text)))
    header = rows[5]
    assert header == [
        "title",
        "source",
        "views",
        "qualified_minutes",
        "excluded_minutes",
        "gross_ngn",
        "paystack_fees_ngn",
        "share_pct",
        "share_ngn",
    ]
    assert rows[6][0] == "t-ada" and rows[6][3] == "50.0" and rows[6][7] == "60"
    labels = {row[0]: row[1] for row in rows if len(row) == 2}
    assert {"withholding_ngn", "net_paid_ngn", "transfer_reference"} <= set(labels)
    assert labels["transfer_reference"].startswith("agpay-")
    pdf = await ada.get(f"{P}/statements/{line}.pdf")
    assert pdf.headers["content-type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF-1.4") and pdf.content.rstrip().endswith(b"%%EOF")
    assert b"Earnings statement" in pdf.content and b"Withholding" in pdf.content
    # Another producer sees nothing.
    assert (await bo.get(f"{P}/statements/{line}.pdf")).status_code == 404
    # The accountant export: admins only, every approved run.
    assert (await ada.get(f"{P}/export.csv")).status_code == 403
    export = await admin.get(f"{P}/export.csv")
    table = list(csv.DictReader(io.StringIO(export.text)))
    assert {r["producer"] for r in table} == {"Ada", "Bo"}
    ada_row = next(r for r in table if r["producer"] == "Ada")
    assert ada_row["month"] == f"{month:%Y-%m}" and ada_row["transfer_reference"].startswith(
        "agpay-"
    )
    assert float(ada_row["share_ngn"]) == line_of(run, "Ada")["earnings_kobo"] / 100


async def test_ad_revenue_entries_are_for_admins_and_closed_once_the_month_is_paid(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    month, ada, _bo, admin = await paying_month(stack, settings)
    body = {"month": f"{month:%Y-%m}", "sponsor": "Kola Drinks", "amount_ngn": 1075}
    assert (await ada.post(f"{P}/ad-revenue", json=body)).status_code == 403
    r = await admin.post(f"{P}/ad-revenue", json=body)
    assert r.status_code == 201
    future = runs.current_month(settings) + timedelta(days=40)
    r2 = await admin.post(f"{P}/ad-revenue", json={**body, "month": f"{future:%Y-%m}"})
    assert r2.json()["error"]["code"] == "PAYOUT_MONTH_INVALID"
    run = await prepare(admin, month)
    assert run["figures"]["ads_kobo"] == 100_000
    await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    late = await admin.post(f"{P}/ad-revenue", json=body)
    assert late.json()["error"]["code"] == "PAYOUT_RUN_APPROVED"
    gone = await admin.delete(f"{P}/ad-revenue/{r.json()['id']}")
    assert gone.json()["error"]["code"] == "PAYOUT_RUN_APPROVED"


async def test_transfer_webhooks_are_checked_against_paystack(
    stack: Stack, wire: Wire, settings: Settings
) -> None:
    from app.integrations.payments import sign

    month, _ada, _bo, admin = await paying_month(stack, settings)
    run = await prepare(admin, month)
    await admin.post(f"{P}/runs/{run['id']}/approve", json={"digest": run["digest"]})
    ref = (await one("SELECT reference FROM payout_transfers"))[0]
    # A signed webhook claiming success for a transfer Paystack never received changes nothing.
    body = json.dumps(
        {"event": "transfer.success", "data": {"reference": ref, "status": "success"}}
    ).encode()
    r = await wire.api.post(
        WEBHOOK, content=body, headers={"x-paystack-signature": sign(SECRET, body)}
    )
    assert r.status_code == 502
    assert (await one("SELECT status FROM payout_transfers"))[0] == "queued"
    # One for a reference we don't know is ignored.
    body = json.dumps(
        {"event": "transfer.success", "data": {"reference": "agpay-other-1"}}
    ).encode()
    r = await wire.api.post(
        WEBHOOK, content=body, headers={"x-paystack-signature": sign(SECRET, body)}
    )
    assert r.json()["outcome"] == "unknown_transfer"
