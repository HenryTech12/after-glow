"""The account data export (D-134): it covers every table about a person, and this file fails
when a new one isn't classified. It also checks, with real rows, that the records the owner
named (playback sessions, watermark codes, piracy reports, appeals, food, payments, payouts)
are in the export, that secrets are withheld, and that other people's rows are not."""

import json
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.db import Base
from app.modules.users import export
from tests.conftest import TEST_DATABASE_URL, Stack, sql, stub_titles
from tests.test_circles_api import viewer

API = "/api/v1"
FILM = "export-film"

# A person column: a foreign key to users or profiles, or a column named like one.
NAMED_LIKE_A_PERSON = re.compile(r"(^|_)(user|profile|producer|reporter|actor)_id$")
LOOKS_SECRET = re.compile(r"hash|_enc$|sealed|secret|token|password|storage_|upload_id")


def _person_columns() -> set[str]:
    found = set()
    for table in Base.metadata.tables.values():
        for column in table.columns:
            targets = {fk.column.table.name for fk in column.foreign_keys}
            if targets & {"users", "profiles"} or (
                not column.foreign_keys and NAMED_LIKE_A_PERSON.search(column.name)
            ):
                found.add(f"{table.name}.{column.name}")
    found.add("users.id")
    return found


def test_every_column_that_points_at_a_person_has_a_role() -> None:
    columns = _person_columns()
    missing = sorted(columns - export.PERSON_COLUMNS.keys())
    assert not missing, (
        "These columns refer to a person but the account export doesn't say what to do with "
        f"them: {missing}. Add each to PERSON_COLUMNS in app/modules/users/export.py."
    )
    stale = sorted(export.PERSON_COLUMNS.keys() - columns)
    assert not stale, f"PERSON_COLUMNS names columns that don't exist: {stale}"


def test_every_table_under_an_exported_table_is_exported_or_explained() -> None:
    owned = set(export.owner_columns()) - {"users", "profiles"}
    tables = Base.metadata.tables
    gaps = []
    for table in tables.values():
        parents = {fk.column.table.name for c in table.columns for fk in c.foreign_keys}
        if not parents & owned:
            continue
        covered = (
            table.name in export.owner_columns()
            or table.name in export.VIA
            or table.name in export.NOT_EXPORTED
        )
        if not covered:
            gaps.append(table.name)
    assert not gaps, (
        f"These tables hang off a person's rows but aren't in the export: {gaps}. Add them to "
        "VIA (exported through the parent) or NOT_EXPORTED (with the reason)."
    )
    for name, via in export.VIA.items():
        assert via.column in tables[name].c and via.parent_column in tables[via.parent].c
        assert via.parent in export.owner_columns(), name
    assert set(export.NOT_EXPORTED) <= set(tables)


def test_secret_looking_columns_of_exported_tables_are_withheld_or_cleared() -> None:
    tables = Base.metadata.tables
    exported = set(export.owner_columns()) | set(export.VIA)
    unclassified = sorted(
        f"{t}.{c.name}"
        for t in exported
        for c in tables[t].columns
        if LOOKS_SECRET.search(c.name)
        and f"{t}.{c.name}" not in export.WITHHELD
        and f"{t}.{c.name}" not in export.NOT_SECRET
    )
    assert not unclassified, (
        f"These exported columns look like secrets: {unclassified}. Put each in WITHHELD, or "
        "in NOT_SECRET if it is safe to give the person."
    )
    for key in [*export.WITHHELD, *export.NOT_SECRET]:
        table, column = key.split(".")
        assert column in tables[table].c, key


async def _ids(email: str) -> tuple[str, str]:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                sa.text(
                    "SELECT u.id, p.id FROM users u JOIN profiles p ON p.user_id = u.id "
                    "WHERE u.email = :e"
                ),
                {"e": email},
            )
        ).first()
    await engine.dispose()
    assert row is not None
    return str(row[0]), str(row[1])


async def _put(table: str, **values: Any) -> None:
    """One row through SQLAlchemy Core, so the columns' Python-side defaults apply."""
    t = Base.metadata.tables[table]
    for column in t.primary_key:
        if (
            isinstance(column.type, sa.Uuid)
            and column.default is None
            and column.name not in values
        ):
            values[column.name] = uuid.uuid4()
    for name, value in list(values.items()):
        if isinstance(t.c[name].type, sa.Uuid) and isinstance(value, str):
            values[name] = uuid.UUID(value)
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as conn:
        await conn.execute(t.insert().values(**values))
    await engine.dispose()


async def _hold_records(user: str, profile: str, tag: str) -> None:
    """One row of each kind the owner named, for this person."""
    now = datetime.now(UTC)
    session = f"ps-{tag}"
    # The stored film a session plays: a licence, its upload, and the asset.
    if tag == "a":
        await _put("licences", title_id=FILM, starts_at=now, ends_at=now + timedelta(days=365))
        await _put(
            "upload_sessions",
            id="up1",
            title_id=FILM,
            filename="f.mp4",
            size=1,
            content_type="video/mp4",
            duration_sec=60.0,
            width=1920,
            height=1080,
            part_size=1,
            part_count=1,
            storage_key="uploads/up1",
            storage_upload_id="u1",
            rights_basis="licensed",
            rights_confirmed_at=now,
            licence_title_id=FILM,
            licence_snapshot={},
            expires_at=now,
        )
        await _put(
            "media_assets",
            id="a1",
            title_id=FILM,
            upload_id="up1",
            bucket="b",
            storage_key="titles/a1",
            filename="f.mp4",
            size=1,
            content_type="video/mp4",
            sha256="0" * 64,
            duration_sec=60.0,
            width=1920,
            height=1080,
            rights_basis="licensed",
            licence_title_id=FILM,
        )
    await _put(
        "playback_sessions",
        id=session,
        key_hash=f"secret-key-hash-{tag}",
        user_id=user,
        profile_id=profile,
        title_id=FILM,
        asset_id="a1",
        territory="NG",
        device="Phone",
        network_hash="nethash1",
        last_seen_at=now,
    )
    await _put(
        "watermark_codes",
        code=f"WM{tag}",
        session_id=session,
        user_id=user,
        profile_id=profile,
        title_id=FILM,
        reason="premiere",
        territory="NG",
    )
    await _put("watch_flags", session_id=session, reason="repeat_views")
    case = str(uuid.uuid4())
    await _put(
        "takedown_cases",
        id=case,
        title_id=FILM,
        platform="website",
        url=f"https://copies.example/{tag}",
        url_key=f"key-{tag}",
        source="viewer",
    )
    await _put("piracy_reports", case_id=case, reporter_id=user, note=f"report {tag}")
    await _put(
        "restriction_appeals",
        user_id=user,
        token_hash=f"secret-appeal-hash-{tag}",
        expires_at=now,
        reason="Leaked",
        suspended=True,
        premieres=True,
        message=f"appeal {tag}",
    )
    await _put(
        "food_links",
        user_id=user,
        access_enc=f"secret-access-{tag}",
        refresh_enc=f"secret-refresh-{tag}",
    )
    await _put("food_orders", user_id=user, profile_name="Ada", amount_minor=450000, currency="NGN")
    await _put(
        "payments",
        reference=f"ref-{tag}",
        user_id=user,
        purpose="premium",
        amount_kobo=250000,
        vat_rate_bp=750,
        vat_kobo=17442,
        net_kobo=232558,
    )
    await _put("payment_events", id=f"evt-{tag}", event="charge.success", reference=f"ref-{tag}")
    run = str(uuid.uuid4())
    await _put(
        "payout_runs",
        id=run,
        month=date(2026, 11 if tag == "a" else 10, 1),
        digest=f"digest-{tag}",
        figures={},
    )
    line = str(uuid.uuid4())
    await _put(
        "payout_lines",
        id=line,
        run_id=run,
        producer_id=user,
        producer_name="Ada Films",
        producer_email=f"{tag}@example.com",
        earnings_kobo=100000,
        withholding_kobo=0,
        reserve_kobo=10000,
        released_kobo=0,
        carried_kobo=0,
        payable_kobo=90000,
        status="pay",
    )
    await _put(
        "payout_transfers",
        line_id=line,
        attempt=1,
        reference=f"tr-{tag}",
        amount_kobo=90000,
        recipient_code="RCP_x",
    )
    await _put(
        "payout_accounts",
        user_id=user,
        bank_code="058",
        bank_name="GTBank",
        account_number_enc=f"secret-account-number-{tag}",
        last4="4321",
        account_name="ADA FILMS",
        recipient_code="RCP_x",
        status="active",
    )


async def test_the_export_holds_every_record_about_the_person_and_no_secrets(
    stack: Stack,
) -> None:
    await stub_titles(FILM)
    ada = await viewer(stack, "ada@example.com", "Ada")
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    a_user, a_profile = await _ids("ada@example.com")
    b_user, b_profile = await _ids("bayo@example.com")
    await _hold_records(a_user, a_profile, "a")
    await _hold_records(b_user, b_profile, "b")

    r = await ada.get(f"{API}/me/export")
    assert r.status_code == 200, r.text
    data = r.json()
    records = data["records"]
    # Every table the export covers is a section, even when empty.
    assert set(records) == set(export.owner_columns()) | set(export.VIA)

    def one(table: str) -> dict[str, Any]:
        rows = records[table]
        assert len(rows) == 1, (table, rows)
        return dict(rows[0])

    assert one("playback_sessions")["id"] == "ps-a"
    assert one("watermark_codes")["code"] == "WMa"
    assert one("watch_flags")["reason"] == "repeat_views"
    assert one("piracy_reports")["note"] == "report a"
    assert one("restriction_appeals")["message"] == "appeal a"
    assert one("food_orders")["amount_minor"] == 450000
    assert one("food_links")["user_id"] == a_user
    assert one("payments")["reference"] == "ref-a"
    assert one("payment_events")["id"] == "evt-a"
    assert one("payout_lines")["payable_kobo"] == 90000
    assert one("payout_transfers")["reference"] == "tr-a"
    assert one("payout_accounts")["last4"] == "4321"
    assert one("users")["id"] == a_user
    assert len(records["sessions"]) >= 1

    text = r.text
    # Withheld: the columns are absent, and no secret value appears anywhere.
    for key in export.WITHHELD:
        table, column = key.split(".")
        for row in records.get(table, []):
            assert column not in row, key
    assert data["withheld"]["food_links.access_enc"]
    assert "secret-" not in text  # no withheld value, anywhere
    held = json.dumps(records)
    for name in ("password_hash", "token_hash", "access_enc", "account_number_enc"):
        assert name not in held, name
    # Bayo's records are not in Ada's export.
    for value in ("ps-b", "WMb", "report b", "appeal b", "ref-b", "evt-b", "tr-b", b_user):
        assert value not in text, value

    # Bayo gets his own.
    theirs = (await bayo.get(f"{API}/me/export")).json()["records"]
    assert [x["id"] for x in theirs["playback_sessions"]] == ["ps-b"]


async def test_staff_actions_name_no_one_and_actions_on_the_account_are_included(
    stack: Stack,
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    await viewer(stack, "bayo@example.com", "Bayo")
    a_user, _ = await _ids("ada@example.com")
    b_user, _ = await _ids("bayo@example.com")
    # Ada (as staff) restricted Bayo; someone restricted Ada.
    await sql(
        "INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, details) "
        "VALUES (:id, :a, 'protection.restricted', 'user', :b, CAST(:d AS jsonb))",
        id=str(uuid.uuid4()),
        a=a_user,
        b=b_user,
        d='{"reason": "about bayo"}',
    )
    await sql(
        "INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, details) "
        "VALUES (:id, :b, 'circles.banned', 'user', :a, CAST(:d AS jsonb))",
        id=str(uuid.uuid4()),
        a=a_user,
        b=b_user,
        d='{"reason": "about ada"}',
    )
    await sql(
        "INSERT INTO premiere_blocks (user_id, reason, created_by) VALUES (:a, 'leak', :b)",
        a=a_user,
        b=b_user,
    )
    r = await ada.get(f"{API}/me/export")
    data = r.json()
    audit = data["records"]["audit_logs"]
    by_me = [x for x in audit if x["action"] == "protection.restricted"]
    about_me = [x for x in audit if x["action"] == "circles.banned"]
    assert by_me == [
        {
            "action": "protection.restricted",
            "target_type": "user",
            "created_at": by_me[0]["created_at"],
            "by_you": True,
        }
    ]
    assert about_me[0]["details"] == {"reason": "about ada"} and not about_me[0]["by_you"]
    block = data["records"]["premiere_blocks"]
    assert block[0]["reason"] == "leak" and "created_by" not in block[0]
    assert b_user not in r.text and "about bayo" not in r.text
