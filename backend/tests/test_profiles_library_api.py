"""Contract tests for /api/v1/profiles and /api/v1/me (library, settings, export, deletion)."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.modules.users.purge import purge
from tests.conftest import PASSWORD, TEST_DATABASE_URL, Stack, stub_titles

P = "/api/v1/profiles"
ME = "/api/v1/me"


@pytest.fixture(autouse=True)
async def _titles(stack: Stack) -> None:
    """The library keeps only titles that exist in the catalogue."""
    await stub_titles(*[f"t{i}" for i in range(110)])


def item(title: str, at: str) -> dict[str, str]:
    return {"id": title, "added_at": at}


def progress(
    title: str, at: str, pos: float = 60, episodes: dict[str, Any] | None = None
) -> dict[str, Any]:
    return {
        "title_id": title,
        "slug": title,
        "kind": "movie",
        "episode": None,
        "next_episode": None,
        "position_sec": pos,
        "duration_sec": 5400,
        "finished": False,
        "updated_at": at,
        "episodes": episodes or {},
    }


async def test_profiles_need_a_session(stack: Stack) -> None:
    guest = await stack.browser()
    r = await guest.get(P)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"


async def test_create_select_update_delete_profiles(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.post(P, json={"name": " Tolu ", "avatar": "sea", "kids": True})
    assert r.status_code == 201
    kid = r.json()
    assert kid["name"] == "Tolu"
    assert kid["max_age"] == 10
    # Two profiles: the next sign-in asks "Who's watching?".
    await b.post("/api/v1/auth/logout")
    r = await b.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.json()["profile"] is None
    assert r.json()["profiles_count"] == 2
    r = await b.get(f"{ME}/library")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "PROFILE_REQUIRED"
    r = await b.post(f"{P}/{kid['id']}/select")
    assert r.json()["profile"]["id"] == kid["id"]
    r = await b.patch(f"{P}/{kid['id']}", json={"kids": False, "data_mode": "saver"})
    assert r.json()["max_age"] is None
    assert r.json()["data_mode"] == "saver"
    r = await b.patch(f"{P}/{kid['id']}", json={"avatar": "violet"})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Pick one of the avatars."
    r = await b.patch(f"{P}/{kid['id']}", json={"data_mode": "ultra"})
    assert r.json()["error"]["message"] == "Unknown data mode."
    r = await b.patch(f"{P}/{kid['id']}", json={"name": "x" * 21})
    assert r.json()["error"]["message"] == "Enter a name up to 20 characters."
    assert (await b.delete(f"{P}/{kid['id']}")).status_code == 204
    # The session falls back to "Who's watching?" when its profile goes.
    assert (await b.get("/api/v1/auth/session")).json()["profile"] is None
    last = (await b.get(P)).json()["items"][0]["id"]
    r = await b.delete(f"{P}/{last}")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "LAST_PROFILE"


async def test_profile_limit_and_preferences(stack: Stack) -> None:
    b = await stack.signup()
    for i in range(4):
        prefs = {"genres": ["drama", 7, "x" * 80] + [f"g{n}" for n in range(40)]}
        r = await b.post(P, json={"name": f"P{i}", "preferences": prefs})
        assert r.status_code == 201
    genres = r.json()["preferences"]["genres"]
    assert genres[0] == "drama"
    assert len(genres[1]) == 64
    assert len(genres) == 30
    r = await b.post(P, json={"name": "Sixth"})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "PROFILE_LIMIT"


async def test_profiles_of_another_account_are_not_found(stack: Stack) -> None:
    ada = await stack.signup()
    bola = await stack.signup("bola@example.com", "Bola")
    theirs = (await bola.get(P)).json()["items"][0]["id"]
    for r in (
        await ada.patch(f"{P}/{theirs}", json={"name": "Mine"}),
        await ada.delete(f"{P}/{theirs}"),
        await ada.post(f"{P}/{theirs}/select"),
        await ada.patch(f"{P}/not-a-uuid", json={"name": "Mine"}),
    ):
        assert r.status_code == 404
        assert r.json()["error"]["code"] == "PROFILE_NOT_FOUND"


async def test_watchlist_and_progress(stack: Stack) -> None:
    b = await stack.signup()
    assert (await b.get(f"{ME}/library")).json() == {"watchlist": [], "progress": []}
    r = await b.put(
        f"{ME}/watchlist",
        json={
            "items": [
                item("t1", "2026-12-01T10:00:00Z"),
                {"id": 5},
                item("t2", "2026-12-02T10:00:00Z"),
                item("t1", "2026-11-01T10:00:00Z"),
            ]
        },
    )
    watch = r.json()["watchlist"]
    assert [w["id"] for w in watch] == ["t2", "t1"]
    assert watch[1]["added_at"].startswith("2026-11-01")
    r = await b.put(f"{ME}/progress", json=progress("t1", "2026-12-03T10:00:00Z", 120))
    assert r.json()["progress"][0]["position_sec"] == 120
    r = await b.put(f"{ME}/progress", json=progress("t1", "2026-12-04T10:00:00Z", 300))
    assert len(r.json()["progress"]) == 1
    assert r.json()["progress"][0]["position_sec"] == 300
    r = await b.put(f"{ME}/progress", json={"title_id": "t9"})
    assert r.status_code == 422
    r = await b.delete(f"{ME}/progress/t1")
    assert r.json()["progress"] == []


async def test_progress_keeps_the_newest_hundred(stack: Stack) -> None:
    b = await stack.signup()
    for i in range(102):
        await b.put(
            f"{ME}/progress", json=progress(f"t{i}", f"2026-12-01T10:{i // 60:02d}:{i % 60:02d}Z")
        )
    kept = [p["title_id"] for p in (await b.get(f"{ME}/library")).json()["progress"]]
    assert len(kept) == 100
    assert "t0" not in kept
    assert "t1" not in kept
    assert kept[0] == "t101"


async def test_libraries_are_per_profile(stack: Stack) -> None:
    b = await stack.signup()
    await b.put(f"{ME}/watchlist", json={"items": [item("t1", "2026-12-01T10:00:00Z")]})
    other = (await b.post(P, json={"name": "Tolu"})).json()["id"]
    await b.post(f"{P}/{other}/select")
    assert (await b.get(f"{ME}/library")).json()["watchlist"] == []


async def test_merge_guest_is_lossless_and_idempotent(stack: Stack) -> None:
    b = await stack.signup()
    await b.put(f"{ME}/watchlist", json={"items": [item("t1", "2026-12-05T10:00:00Z")]})
    await b.put(
        f"{ME}/progress",
        json=progress(
            "t1",
            "2026-12-05T10:00:00Z",
            500,
            {"e1": {"position_sec": 10, "duration_sec": 20, "finished": False}},
        ),
    )
    guest = {
        "watchlist": [
            item("t1", "2026-12-01T10:00:00Z"),
            item("t2", "2026-12-02T10:00:00Z"),
            "junk",
        ],
        "progress": [
            progress(
                "t1",
                "2026-12-01T10:00:00Z",
                50,
                {"e2": {"position_sec": 5, "duration_sec": 20, "finished": True}},
            ),
            progress("t3", "2026-12-02T10:00:00Z", 70),
            {"title_id": "broken"},
        ],
    }
    r = await b.post(f"{ME}/merge-guest", json=guest)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    r = await b.post(f"{ME}/merge-guest", json=guest, headers={"idempotency-key": "k1"})
    lib = r.json()
    assert {w["id"] for w in lib["watchlist"]} == {"t1", "t2"}
    t1 = next(w for w in lib["watchlist"] if w["id"] == "t1")
    assert t1["added_at"].startswith("2026-12-01")
    by_title = {p["title_id"]: p for p in lib["progress"]}
    assert set(by_title) == {"t1", "t3"}
    assert by_title["t1"]["position_sec"] == 500
    assert set(by_title["t1"]["episodes"]) == {"e1", "e2"}
    # Retried with the same key: merged once, same result.
    await b.put(f"{ME}/watchlist", json={"items": []})
    r = await b.post(f"{ME}/merge-guest", json=guest, headers={"idempotency-key": "k1"})
    assert r.json()["watchlist"] == []


async def test_settings_defaults_save_and_validation(stack: Stack) -> None:
    b = await stack.signup()
    s = (await b.get(f"{ME}/settings")).json()
    assert s["notifications"]["party_invites"] == {"in_app": True, "push": True, "email": True}
    assert s["notifications"]["weekly_picks"] == {"in_app": False, "push": False, "email": False}
    # Films you asked for (D-092): on everywhere, email included.
    assert s["notifications"]["requests"] == {"in_app": True, "push": True, "email": True}
    assert s["quiet_hours"] == {
        "enabled": False,
        "start": "22:00",
        "end": "07:00",
        "timezone": "Africa/Lagos",
    }
    assert s["privacy"] == {
        "circle_mode": "private",
        "who_can_invite": "following",
        "party_requests": True,
        "history_visibility": "only_me",
    }
    s["notifications"]["weekly_picks"] = {"in_app": True, "push": True, "email": True}
    s["notifications"]["party_invites"]["email"] = False
    s["quiet_hours"] = {
        "enabled": True,
        "start": "23:30",
        "end": "06:00",
        "timezone": "Europe/London",
    }
    s["privacy"]["circle_mode"] = "anonymous"
    r = await b.put(f"{ME}/settings", json=s)
    saved = r.json()
    # Weekly picks stays email-only.
    assert saved["notifications"]["weekly_picks"] == {"in_app": False, "push": False, "email": True}
    assert saved["notifications"]["party_invites"]["email"] is False
    assert saved["quiet_hours"]["timezone"] == "Europe/London"
    assert (await b.get(f"{ME}/settings")).json() == saved
    for bad, message in (
        ({"quiet_hours": {"start": "25:00"}}, "Use a time like 22:00."),
        ({"quiet_hours": {"timezone": "Mars/Base"}}, "Unknown time zone."),
        ({"privacy": {"who_can_invite": "anyone"}}, "Choose one of the options."),
    ):
        r = await b.put(f"{ME}/settings", json=bad)
        assert r.status_code == 422
        assert r.json()["error"]["message"] == message
    guest = await stack.browser()
    assert (await guest.get(f"{ME}/settings")).status_code == 401


async def test_export_holds_the_account(stack: Stack) -> None:
    b = await stack.signup()
    await b.put(f"{ME}/watchlist", json={"items": [item("t1", "2026-12-01T10:00:00Z")]})
    data = (await b.get(f"{ME}/export")).json()
    assert data["user"]["email"] == "ada@example.com"
    assert len(data["profiles"]) == 1
    assert data["libraries"][data["profiles"][0]["id"]]["watchlist"][0]["id"] == "t1"
    assert data["roles"] == []
    # `withheld` names the hash column; nothing else carries it or its value.
    assert data["withheld"]["users.password_hash"]
    assert "password_hash" not in str({k: v for k, v in data.items() if k != "withheld"})
    assert "argon2" not in str(data)


async def test_delete_account_needs_email_and_password(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.request("DELETE", ME, json={"email": "other@example.com", "password": PASSWORD})
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Type your account’s email to confirm."
    r = await b.request("DELETE", ME, json={"email": "ada@example.com", "password": "wrong"})
    assert r.json()["error"]["message"] == "Your password is not right."


async def test_delete_account_waits_seven_days_and_can_be_cancelled(stack: Stack) -> None:
    b = await stack.signup()
    phone = await stack.browser()
    await phone.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    r = await b.request("DELETE", ME, json={"email": "ADA@example.com", "password": PASSWORD})
    assert r.status_code == 202
    when = datetime.fromisoformat(r.json()["delete_after"])
    assert timedelta(days=6, hours=23) < when - datetime.now(UTC) <= timedelta(days=7)
    # Signed out everywhere; signing in does not undo it.
    assert (await b.get("/api/v1/auth/session")).json()["user"] is None
    assert (await phone.get("/api/v1/auth/session")).json()["user"] is None
    r = await b.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 409 and r.json()["error"]["code"] == "ACCOUNT_DELETION_PENDING"
    payload, queue = stack.outbox[-1]
    assert payload["template"] == "deletion_scheduled" and queue == "email_security"
    assert payload["context"]["link"].startswith("http://localhost:3000/restore?token=")
    assert payload["context"]["date"] == f"{when.day} {when:%B %Y}"
    # The emailed link keeps the account, once.
    token = stack.link("deletion_scheduled")
    assert (await b.post("/api/v1/auth/restore", json={"token": token})).status_code == 204
    assert (await b.post("/api/v1/auth/restore", json={"token": token})).status_code == 400
    r = await b.post("/api/v1/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert r.status_code == 200


async def test_purge_erases_accounts_after_the_grace_period(stack: Stack) -> None:
    b = await stack.signup()
    await b.put(
        f"{ME}/watchlist", json={"items": [{"id": "t1", "added_at": "2026-12-20T10:00:00Z"}]}
    )
    keep = await stack.signup("bola@example.com", "Bola")
    await b.request("DELETE", ME, json={"email": "ada@example.com", "password": PASSWORD})
    engine = create_async_engine(TEST_DATABASE_URL)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    settings = stack.app.state.settings
    # Not yet: the grace period is running.
    assert (await purge(maker, settings))["accounts"] == 0
    counts = await purge(maker, settings, now=datetime.now(UTC) + timedelta(days=7, minutes=1))
    assert counts["accounts"] == 1
    async with engine.connect() as conn:
        emails = [r[0] for r in (await conn.execute(text("SELECT email FROM users"))).all()]
        left = (await conn.execute(text("SELECT count(*) FROM watchlist_items"))).scalar_one()
        audit = (
            await conn.execute(
                text("SELECT count(*) FROM audit_logs WHERE action = 'account.deleted'")
            )
        ).scalar_one()
    await engine.dispose()
    assert emails == ["bola@example.com"] and left == 0 and audit == 1
    assert (await keep.get("/api/v1/auth/session")).json()["user"] is not None
    # The address is free again.
    await stack.signup()


async def test_purge_removes_ended_sessions_and_links(stack: Stack) -> None:
    await stack.signup()
    engine = create_async_engine(TEST_DATABASE_URL)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    counts = await purge(
        maker, stack.app.state.settings, now=datetime.now(UTC) + timedelta(days=31)
    )
    await engine.dispose()
    assert counts["sessions"] == 1
