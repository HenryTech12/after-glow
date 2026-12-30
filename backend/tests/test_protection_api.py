"""Producer trust over HTTP (P4, D-122 to D-127): session watermarks during premieres and on
titles a producer protects, the admin leak trace and account actions, viewers' reports and the
takedown queue with notice drafts, and the daily YouTube search against the stand-in."""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from redis.asyncio import Redis

from app.core.config import Settings
from app.core.errors import AppError
from app.integrations.youtube import YouTube, parse_duration
from app.integrations.youtube.stub import OWN_CHANNEL, StubState, create_stub
from app.modules.protection import links, monitor, watermark
from tests.conftest import PASSWORD, TEST_REDIS_URL, Browser, Stack, grant, sql
from tests.test_billing_api import set_premiere
from tests.test_catalogue_studio_api import staff
from tests.test_circles_api import viewer
from tests.test_playback_api import one, publish
from tests.test_playback_api import settings as playback
from tests.test_subtitles_api import ready_cut
from tests.test_uploads_api import OKADA
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued

_ = (editor, queued, playback)
API = "/api/v1"
YT = "https://www.youtube.com/watch?v=abcdEFGH123"


@pytest.fixture
def settings(playback: Settings) -> Settings:
    return playback.model_copy(
        update={"youtube_own_channel_ids": [OWN_CHANNEL], "youtube_daily_searches": 3}
    )


async def play(b: Browser) -> Any:
    return await b.post(f"{API}/playback/{OKADA}", headers={"cf-ipcountry": "NG"})


async def ticket(email: str) -> None:
    await sql(
        "INSERT INTO premiere_tickets (user_id, title_id, source, starts_at, ends_at) "
        "SELECT id, :t, 'purchase', now() - interval '1 hour', now() + interval '2 days' "
        "FROM users WHERE email = :e",
        t=OKADA,
        e=email,
    )


@pytest.fixture
async def cut(editor: Browser, queued: list[str]) -> str:
    return await publish(await ready_cut(editor))


@pytest.fixture
async def admin(stack: Stack) -> Browser:
    return await staff(stack, "root@example.com", "admin")


# --- Watermarks -------------------------------------------------------------------------


async def test_premiere_sessions_carry_a_code_that_traces_to_the_account(
    stack: Stack, editor: Browser, cut: str, admin: Browser
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    r = await play(ada)
    assert r.status_code == 200 and r.json()["watermark"] is None
    assert (await set_premiere(editor)).status_code == 200
    await ticket("ada@example.com")
    r = await play(ada)
    assert r.status_code == 200, r.text
    mark = r.json()["watermark"]
    assert len(mark) == 9 and mark[4] == "-"
    # The code holds no personal data: random letters from the party-code alphabet.
    assert all(c in watermark.ALPHABET for c in mark.replace("-", ""))
    assert "ada" not in mark.lower()
    row = await one("SELECT reason, session_id FROM watermark_codes")
    assert row[0] == "premiere" and row[1] == r.json()["session_id"]

    # The trace: admins only, lower case and spaces accepted, every look-up audit-logged.
    assert (
        await editor.post(f"{API}/studio/protection/trace", json={"code": mark})
    ).status_code == 403
    t = await admin.post(f"{API}/studio/protection/trace", json={"code": f" {mark.lower()} "})
    assert t.status_code == 200, t.text
    body = t.json()
    assert body["account"]["email"] == "ada@example.com"
    assert body["session"]["id"] == r.json()["session_id"]
    assert body["title_id"] == OKADA and body["reason"] == "premiere"
    bad = await admin.post(f"{API}/studio/protection/trace", json={"code": "0000-1111"})
    assert bad.json()["error"]["code"] == "WATERMARK_CODE_INVALID"
    missing = await admin.post(f"{API}/studio/protection/trace", json={"code": "ABCD-EFGH"})
    assert missing.status_code == 404
    assert await one("SELECT count(*) FROM audit_logs WHERE action = 'protection.trace'") == (2,)


async def test_a_producer_can_watermark_their_title_outside_premieres(
    stack: Stack, cut: str, editor: Browser
) -> None:
    maker = await stack.signup("maker@example.com", "Maker")
    await grant("maker@example.com", "creator")
    url = f"{API}/studio/titles/{OKADA}/protection"
    # Not theirs yet: not found.
    assert (await maker.put(url, json={"watermark_always": True})).status_code == 404
    await sql(
        "UPDATE titles SET submitted_by = (SELECT id FROM users WHERE email = 'maker@example.com') "
        "WHERE id = :t",
        t=OKADA,
    )
    r = await maker.put(url, json={"watermark_always": True})
    assert r.status_code == 200 and r.json()["watermark_always"] is True
    assert (await maker.get(url)).json()["watermark_always"] is True
    # Guests too (OKADA allows guest playback): the code traces to the session only.
    guest = await stack.browser()
    g = await play(guest)
    assert g.status_code == 200 and g.json()["watermark"]
    assert await one("SELECT user_id, reason FROM watermark_codes") == (None, "producer")
    assert (await editor.put(url, json={"watermark_always": False})).status_code == 200
    assert (await play(await stack.browser(ip="198.51.100.9"))).json()["watermark"] is None


# --- Account actions --------------------------------------------------------------------


async def test_one_click_blocks_premieres_and_suspends(
    stack: Stack, editor: Browser, cut: str, admin: Browser
) -> None:
    ada = await viewer(stack, "ada@example.com", "Ada")
    uid = str((await one("SELECT id FROM users WHERE email = 'ada@example.com'"))[0])
    base = f"{API}/studio/protection/accounts/{uid}"
    r = await admin.post(f"{base}/restrict", json={"suspend": False, "reason": "Leak ABCD-2345"})
    assert r.status_code == 200 and r.json()["premiere_blocked"] is True
    await set_premiere(editor)
    await ticket("ada@example.com")
    assert (await play(ada)).json()["error"]["code"] == "PREMIERE_BLOCKED"
    assert [p for p, _ in stack.outbox if p["template"] == "account_restricted"]

    r = await admin.post(f"{base}/restrict", json={"reason": "Leak ABCD-2345", "code": "ABCD-2345"})
    assert r.json()["suspended_at"]
    # Signed out at once, and can't sign in again.
    assert (await ada.get(f"{API}/auth/session")).json().get("user") is None
    again = await (await stack.browser()).post(
        f"{API}/auth/login", json={"email": "ada@example.com", "password": PASSWORD}
    )
    assert again.json()["error"]["code"] == "ACCOUNT_SUSPENDED"
    actions = await one(
        "SELECT string_agg(action, ',' ORDER BY action) FROM audit_logs "
        "WHERE action LIKE 'protection.%'"
    )
    assert actions == ("protection.premiere_block,protection.suspend",)

    # Staff and yourself can't be restricted here.
    eid = str((await one("SELECT id FROM users WHERE email = 'ed@example.com'"))[0])
    r = await admin.post(
        f"{API}/studio/protection/accounts/{eid}/restrict", json={"reason": "x y z"}
    )
    assert r.json()["error"]["code"] == "CANNOT_RESTRICT_STAFF"
    assert (await editor.post(f"{base}/restrict", json={"reason": "abc"})).status_code == 403

    r = await admin.post(f"{base}/lift", json={"premieres": True, "suspension": True})
    assert (r.json()["suspended_at"], r.json()["premiere_blocked"]) == (None, False)
    ok = await (await stack.browser()).post(
        f"{API}/auth/login", json={"email": "ada@example.com", "password": PASSWORD}
    )
    assert ok.status_code == 200


async def test_the_holder_appeals_by_the_emailed_link_and_an_admin_decides(
    stack: Stack, admin: Browser
) -> None:
    await viewer(stack, "ada@example.com", "Ada")
    uid = str((await one("SELECT id FROM users WHERE email = 'ada@example.com'"))[0])
    base = f"{API}/studio/protection/accounts/{uid}"
    r = await admin.post(f"{base}/restrict", json={"reason": "Your account shared a premiere."})
    assert r.status_code == 200
    mail = [p for p, _ in stack.outbox if p["template"] == "account_restricted"][-1]
    # The email gives the reason and links to the appeal form, not to the app.
    assert mail["context"]["reason"] == "Your account shared a premiere."
    assert "/appeal?token=" in mail["context"]["link"]
    first = stack.link("account_restricted")

    # A second restriction sends a new link; the unused first one stops working.
    await admin.post(f"{base}/lift", json={"premieres": True})
    await admin.post(f"{base}/restrict", json={"suspend": False, "reason": "Shared again."})
    token = stack.link("account_restricted")
    assert token != first
    anyone = await stack.browser()  # signed out: a suspended holder can't sign in
    r = await anyone.get(f"{API}/appeals/{first}")
    assert r.json()["error"]["code"] == "APPEAL_LINK_INVALID"
    r = await anyone.get(f"{API}/appeals/{token}")
    assert r.status_code == 200, r.text
    view = r.json()
    assert (view["status"], view["suspended"], view["premieres"]) == ("invited", True, True)
    assert "email" not in view and view["reason"] == "Shared again."

    short = await anyone.post(f"{API}/appeals/{token}", json={"message": "No"})
    assert short.status_code == 422
    msg = "My brother used my phone at the premiere; I have changed my password."
    r = await anyone.post(f"{API}/appeals/{token}", json={"message": msg})
    assert r.json()["status"] == "open"
    again = await anyone.post(f"{API}/appeals/{token}", json={"message": msg})
    assert again.json()["error"]["code"] == "APPEAL_ALREADY_SENT"

    # Admins only.
    assert (await anyone.get(f"{API}/studio/protection/appeals")).status_code in (401, 403)
    q = (await admin.get(f"{API}/studio/protection/appeals")).json()
    assert q["open"] == 1 and q["items"][0]["message"] == msg
    appeal = q["items"][0]
    assert (appeal["still_suspended"], appeal["still_blocked"]) == (True, True)

    r = await admin.post(
        f"{API}/studio/protection/appeals/{appeal['id']}/decide",
        json={"outcome": "overturned", "note": "Thanks for explaining. Keep your phone locked."},
    )
    assert r.status_code == 200, r.text
    done = r.json()
    assert done["status"] == "overturned"
    assert (done["still_suspended"], done["still_blocked"]) == (False, False)
    ok = await (await stack.browser()).post(
        f"{API}/auth/login", json={"email": "ada@example.com", "password": PASSWORD}
    )
    assert ok.status_code == 200
    outcome = [p for p, _ in stack.outbox if p["template"] == "appeal_outcome"]
    assert outcome[-1]["context"]["outcome"] == "overturned"
    r = await admin.post(
        f"{API}/studio/protection/appeals/{appeal['id']}/decide",
        json={"outcome": "upheld", "note": "abc"},
    )
    assert r.json()["error"]["code"] == "APPEAL_DECIDED"
    decided = (await admin.get(f"{API}/studio/protection/appeals?status=decided")).json()
    assert [a["status"] for a in decided["items"]] == ["overturned"]
    actions = await one(
        "SELECT string_agg(action, ',' ORDER BY created_at) FROM audit_logs "
        "WHERE action LIKE 'protection.appeal%'"
    )
    assert actions == ("protection.appeal_sent,protection.appeal_overturned",)

    # An upheld appeal keeps the restriction, and the link expires after the window.
    await admin.post(f"{base}/restrict", json={"reason": "Leak ABCD-2345"})
    late = stack.link("account_restricted")
    await sql(
        "UPDATE restriction_appeals SET expires_at = now() - interval '1 minute' "
        "WHERE status = 'invited'"
    )
    r = await anyone.get(f"{API}/appeals/{late}")
    assert (r.status_code, r.json()["error"]["code"]) == (410, "APPEAL_LINK_EXPIRED")


# --- Reports and takedowns --------------------------------------------------------------


async def test_viewer_reports_land_on_one_case_per_copy(
    stack: Stack, editor: Browser, queued: list[str]
) -> None:
    guest = await stack.browser()
    body = {"title_id": OKADA, "url": YT}
    assert (await guest.post(f"{API}/piracy-reports", json=body)).status_code == 401
    ada = await viewer(stack, "ada@example.com", "Ada")
    r = await ada.post(f"{API}/piracy-reports", json=body)
    assert r.status_code == 202 and r.json()["platform"] == "youtube"
    # The same copy, spelt differently, by the same and by another viewer.
    await ada.post(
        f"{API}/piracy-reports", json={**body, "url": "https://youtu.be/abcdEFGH123?si=x"}
    )
    bayo = await viewer(stack, "bayo@example.com", "Bayo")
    await bayo.post(
        f"{API}/piracy-reports",
        json={**body, "url": "https://m.youtube.com/watch?v=abcdEFGH123&feature=share"},
    )
    assert await one("SELECT count(*), max(reports), max(source) FROM takedown_cases") == (
        1,
        2,
        "viewer",
    )
    bad = await ada.post(f"{API}/piracy-reports", json={**body, "url": "javascript:alert(1)//x"})
    assert bad.json()["error"]["code"] == "LINK_INVALID"
    tg = await ada.post(f"{API}/piracy-reports", json={**body, "url": "https://t.me/films/42"})
    assert tg.json()["platform"] == "telegram"

    q = (await editor.get(f"{API}/studio/takedowns")).json()
    assert len(q["items"]) == 2 and q["counts"]["new"] == 2
    yt = next(c for c in q["items"] if c["platform"] == "youtube")
    # Notice drafts are prefilled and marked for the lawyer.
    n = (await editor.get(f"{API}/studio/takedowns/{yt['id']}/notice")).json()
    assert n["body"].startswith("DRAFT") and YT in n["body"] and "review" in n["review_note"]
    r = await editor.post(
        f"{API}/studio/takedowns/{yt['id']}/status", json={"status": "notice_sent"}
    )
    assert r.json()["notice_sent_at"] and r.json()["closed_at"] is None
    r = await editor.post(f"{API}/studio/takedowns/{yt['id']}/status", json={"status": "removed"})
    assert r.json()["removed_at"] and r.json()["closed_at"]
    assert [e["kind"] for e in r.json()["events"]] == [
        "opened",
        "reported",
        "reported",
        "status",
        "status",
    ]
    # Reported again once removed: it is back up, so the case reopens.
    await (await viewer(stack, "chi@example.com", "Chi")).post(f"{API}/piracy-reports", json=body)
    d = (await editor.get(f"{API}/studio/takedowns/{yt['id']}")).json()
    assert (d["status"], d["closed_at"], d["reports"]) == ("new", None, 3)


async def test_producers_request_and_follow_takedowns_for_their_titles_only(
    stack: Stack, editor: Browser, queued: list[str]
) -> None:
    maker = await stack.signup("maker@example.com", "Maker")
    await grant("maker@example.com", "creator")
    body = {
        "title_id": OKADA,
        "url": "https://example.net/watch/okada-kings.mp4",
        "note": "Seen on a pirate site",
    }
    assert (await maker.post(f"{API}/studio/takedowns", json=body)).status_code == 404
    await sql(
        "UPDATE titles SET submitted_by = (SELECT id FROM users WHERE email = 'maker@example.com') "
        "WHERE id = :t",
        t=OKADA,
    )
    r = await maker.post(f"{API}/studio/takedowns", json=body)
    assert r.status_code == 201 and (r.json()["platform"], r.json()["source"]) == (
        "website",
        "producer",
    )
    cid = r.json()["id"]
    assert len((await maker.get(f"{API}/studio/takedowns")).json()["items"]) == 1
    assert (
        await maker.post(f"{API}/studio/takedowns/{cid}/status", json={"status": "removed"})
    ).status_code == 403
    assert (await maker.get(f"{API}/studio/takedowns/{cid}/notice")).status_code == 403
    r = await maker.post(f"{API}/studio/takedowns/{cid}/notes", json={"note": "Still up today"})
    assert r.json()["events"][-1]["note"] == "Still up today" and r.json()["can_manage"] is False
    # Another creator sees none of it.
    other = await stack.signup("other@example.com", "Other")
    await grant("other@example.com", "creator")
    assert (await other.get(f"{API}/studio/takedowns")).json()["items"] == []
    assert (await other.get(f"{API}/studio/takedowns/{cid}")).status_code == 404
    # Plain viewers get no queue.
    assert (
        await (await viewer(stack, "ada@example.com", "Ada")).get(f"{API}/studio/takedowns")
    ).status_code == 403


# --- YouTube monitoring -----------------------------------------------------------------


@pytest.fixture
async def yt() -> Any:
    state = StubState()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_stub(state)), base_url="http://yt"
    ) as http:
        yield YouTube(http, "stand-in-key", "http://yt"), state


async def test_the_daily_search_lists_suspects_for_review_only(
    stack: Stack, editor: Browser, queued: list[str], settings: Settings, yt: Any
) -> None:
    client, state = yt
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.flushdb()
    at = datetime.now(UTC)
    async with stack.app.state.db.sessionmaker() as db:
        out = await monitor.run(db, redis, settings, client, at)
        assert out == {"searched": 3, "new_hits": 3}
        # Budget spent for the day (3 searches): nothing more today.
        assert await monitor.run(db, redis, settings, client, at) == {"searched": 0, "new_hits": 0}
        # Without a key it doesn't run at all.
        assert "skipped" in await monitor.run(db, redis, settings, None, at)
    # One suspect per title: the full-length stranger's upload, not the trailer or our own.
    rows = await one(
        "SELECT count(*), count(DISTINCT title_id), bool_and(video_id LIKE '%f') FROM monitor_hits"
    )
    assert rows == (3, 3, True)
    page = (await editor.get(f"{API}/studio/monitor/hits")).json()
    assert len(page["items"]) == 3 and page["items"][0]["status"] == "new"
    first, second = page["items"][0]["id"], page["items"][1]["id"]
    r = await editor.post(f"{API}/studio/monitor/hits/{first}/open-case")
    assert r.json()["status"] == "case_opened" and r.json()["case_id"]
    assert (await editor.post(f"{API}/studio/monitor/hits/{first}/dismiss")).status_code == 409
    assert (await editor.post(f"{API}/studio/monitor/hits/{second}/dismiss")).json()[
        "status"
    ] == "dismissed"
    assert await one("SELECT source, status FROM takedown_cases") == ("monitor", "new")
    status = (await editor.get(f"{API}/studio/monitor")).json()
    assert status["searched_today"] == 3 and status["searches_per_day"] == 3
    # Nothing was sent anywhere: the stand-in only answered searches and look-ups.
    assert state.searches == 3

    # An exhausted quota stops the run and uses up the day's budget.
    await redis.flushdb()
    state.quota_exceeded = True
    async with stack.app.state.db.sessionmaker() as db:
        assert await monitor.run(db, redis, settings, client, at + timedelta(days=1)) == {
            "searched": 0,
            "new_hits": 0,
        }
    assert await monitor.searched_today(redis, at + timedelta(days=1)) == 3
    await redis.aclose()


async def test_run_now_needs_a_key_and_an_admin(
    stack: Stack, editor: Browser, admin: Browser
) -> None:
    assert (await editor.post(f"{API}/studio/monitor/run")).status_code == 403
    assert (await admin.post(f"{API}/studio/monitor/run")).json()["error"]["code"] == "MONITOR_OFF"


# --- Units ------------------------------------------------------------------------------


def test_links_and_codes() -> None:
    same = [
        YT,
        "https://youtu.be/abcdEFGH123",
        "http://www.youtube.com/watch?v=abcdEFGH123&t=40s#x",
        "https://youtube.com/shorts/abcdEFGH123",
    ]
    assert len({links.key_of(u) for u in same}) == 1
    assert links.platform_of("https://web.facebook.com/watch/?v=1") == "facebook"
    assert links.platform_of("https://vm.tiktok.com/ZM123/") == "tiktok"
    assert links.platform_of("https://notyoutube.com/x") == "website"
    for bad in ("ftp://x.com/a", "https://user:pw@x.com/a", "https://localhost/a"):
        with pytest.raises(AppError, match="full link"):
            links.clean(bad)
    assert watermark.normalise("abcd-2345") == "ABCD2345"
    assert watermark.normalise("ABCD-1234") is None  # 1 is never in a code
    assert parse_duration("PT1H42M7S") == 6127 and parse_duration("P1DT1S") == 86401
    assert parse_duration("") is None
    assert monitor.matches("Okada Kings", "OKADA KINGS - full movie (2024)")
    assert not monitor.matches("Okada Kings", "Okadakings remix")
