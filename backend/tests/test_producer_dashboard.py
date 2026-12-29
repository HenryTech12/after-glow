"""The producer dashboard (D-090): qualified watch time credited by the server on authorised
streams only, views, the busiest scenes of the period, retention and places (D-091), the
producer's time zone, who sees which titles, and demo figures kept apart and labelled."""

import asyncio
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import cli
from app.core.config import get_settings
from app.modules.playback.service import CREDIT_SLACK_SECONDS, qualifying_seconds, watched_buckets
from app.modules.producer.demo import DemoRefused, seed_demo
from app.modules.producer.service import Period
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant, sql
from tests.test_playback_api import beat, one, start, start_url
from tests.test_playback_api import cut as cut
from tests.test_playback_api import settings as settings
from tests.test_uploads_api import OKADA
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued

_ = (cut, editor, queued, settings)

DASH = "/api/v1/studio/dashboard"
# The CDN's location headers (the city with stray spacing, as headers can come).
LAGOS = {"cf-ipcountry": "NG", "cf-ipcity": " Lagos\n"}


async def creator(stack: Stack, email: str = "pro@example.com") -> Browser:
    b = await stack.signup(email, "Pro")
    await grant(email, "creator")
    return b


async def owns(email: str, title_id: str = OKADA) -> None:
    await sql(
        "UPDATE titles SET submitted_by = (SELECT id FROM users WHERE email = :e) WHERE id = :t",
        e=email,
        t=title_id,
    )


async def backdate(session_id: str, seconds: int) -> None:
    """As if the last beat came `seconds` ago."""
    await sql(
        "UPDATE playback_sessions SET last_seen_at = now() - make_interval(secs => :s) "
        "WHERE id = :i",
        s=seconds,
        i=session_id,
    )


async def credited(session_id: str) -> tuple[float, bool]:
    row = await one(
        "SELECT credited_seconds, qualified_at IS NOT NULL FROM playback_sessions WHERE id = :i",
        i=session_id,
    )
    return float(row[0]), bool(row[1])


def test_the_qualifying_threshold() -> None:
    assert qualifying_seconds(None) == 120
    assert qualifying_seconds(0) == 120
    assert qualifying_seconds(60) == 6  # a 1-minute short: 10%
    assert qualifying_seconds(600) == 60  # 10 minutes: 10%
    assert qualifying_seconds(1200) == 120  # 20 minutes and longer: 2 minutes
    assert qualifying_seconds(7200) == 120


async def test_watch_time_is_credited_on_authorised_streams_only(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer)).json()
    sid = s["session_id"]
    # The cut runs 60 s, so the session qualifies at 6 s of credited play.
    assert (await one("SELECT threshold_seconds FROM playback_sessions WHERE id = :i", i=sid))[
        0
    ] == 6
    # A batch claiming 55 s just after the start: no more than the time since (plus slack),
    # measured here rather than assumed, so a slow runner doesn't break it.
    r = await beat(viewer, s, qoe={"seq": 1, "played_sec": 55})
    assert r.status_code == 200, r.text
    since = await one(
        "SELECT EXTRACT(EPOCH FROM now() - started_at) FROM playback_sessions WHERE id = :i",
        i=sid,
    )
    first, qualified = await credited(sid)
    assert 0 < first <= float(since[0]) + CREDIT_SLACK_SECONDS
    assert first < 55
    assert qualified == (first >= 6)
    # A minute later, 50 s of play: credited in full, and the session is now a view.
    await backdate(sid, 60)
    assert (await beat(viewer, s, qoe={"seq": 2, "played_sec": 50})).status_code == 200
    second, qualified = await credited(sid)
    assert second == pytest.approx(first + 50) and qualified
    # The same batch again counts once; a paused beat with no batch credits nothing.
    await backdate(sid, 60)
    assert (await beat(viewer, s, qoe={"seq": 2, "played_sec": 50})).status_code == 200
    assert (await beat(viewer, s, playing=False)).status_code == 200
    assert (await credited(sid))[0] == pytest.approx(second)
    # Rights withdrawn: the refused beat's play time is not credited.
    await backdate(sid, 60)
    await sql("UPDATE licences SET territory_mode = 'allow' WHERE title_id = :t", t=OKADA)
    r = await beat(viewer, s, qoe={"seq": 3, "played_sec": 40})
    assert r.json()["error"]["code"] == "TITLE_NOT_AVAILABLE_IN_REGION"
    assert (await credited(sid))[0] == pytest.approx(second)


async def test_the_end_credits_the_last_stretch(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer)).json()
    await backdate(s["session_id"], 30)
    r = await viewer.post(
        f"/api/v1/playback/sessions/{s['session_id']}/end",
        json={"key": s["session_key"], "qoe": {"seq": 1, "played_sec": 20}},
    )
    assert r.status_code == 204
    seconds, qualified = await credited(s["session_id"])
    assert seconds == pytest.approx(20) and qualified


async def test_who_sees_the_dashboard(stack: Stack, cut: str, editor: Browser) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    assert (await viewer.get(DASH)).json()["error"]["code"] == "STUDIO_FORBIDDEN"
    assert (await (await stack.browser()).get(DASH)).status_code == 401
    pro = await creator(stack)
    assert (await pro.get(f"{DASH}?days=5")).status_code == 422
    # A creator without published titles: an empty live dashboard, no earnings.
    empty = (await pro.get(DASH)).json()
    assert empty["source"] == "live" and empty["scope"] == "own"
    assert empty["totals"] == {"plays": 0, "views": 0, "watch_seconds": 0}
    assert empty["earnings"] is None and empty["titles"] == [] and empty["scenes"] == []
    assert len(empty["daily"]) == 28 and empty["until"] == datetime.now(UTC).date().isoformat()
    assert len((await pro.get(f"{DASH}?days=7")).json()["daily"]) == 7
    # Staff see every title.
    assert (await editor.get(DASH)).json()["scope"] == "all"


async def test_live_figures(stack: Stack, cut: str, editor: Browser) -> None:
    pro = await creator(stack)
    await owns("pro@example.com")
    viewer = await stack.signup("vi@example.com", "Vi")
    watched = (await start(viewer)).json()
    await backdate(watched["session_id"], 60)
    await beat(viewer, watched, qoe={"seq": 1, "played_sec": 45})
    await viewer.post(
        f"/api/v1/playback/sessions/{watched['session_id']}/end",
        json={"key": watched["session_key"]},
    )
    sampled = (await start(viewer)).json()  # a play that never qualified
    await viewer.post(
        f"/api/v1/playback/sessions/{sampled['session_id']}/end",
        json={"key": sampled["session_key"]},
    )
    for b, emoji, n, days_ago in (
        (3, "😂", 9, 0),
        (3, "🔥", 4, 1),
        (5, "😮", 2, 0),
        (7, "😢", 50, 40),  # outside 28 days: only the 90-day period shows it
    ):
        await sql(
            "INSERT INTO reaction_hours (title_id, episode_key, bin, emoji, hour, count) "
            "VALUES (:t, '', :b, :e, date_trunc('hour', now()) - make_interval(days => :d), :n)",
            t=OKADA,
            b=b,
            e=emoji,
            d=days_ago,
            n=n,
        )
    d = (await pro.get(DASH)).json()
    assert d["source"] == "live" and d["earnings"] is None
    assert d["totals"] == {"plays": 2, "views": 1, "watch_seconds": 45}
    assert [(t["title_id"], t["plays"], t["views"], t["watch_seconds"]) for t in d["titles"]] == [
        (OKADA, 2, 1, 45)
    ]
    assert d["daily"][-1] == {"day": d["until"], "views": 1, "watch_seconds": 45}
    assert sum(x["views"] for x in d["daily"]) == 1
    assert [(s["start_sec"], s["end_sec"], s["reactions"], s["emoji"]) for s in d["scenes"]] == [
        (30, 40, 13, "😂"),
        (50, 60, 2, "😮"),
    ]
    assert d["scenes"][0]["episode_id"] is None and d["scenes"][0]["title"]
    quarter = (await pro.get(f"{DASH}?days=90")).json()["scenes"]
    assert [(s["start_sec"], s["reactions"]) for s in quarter] == [(70, 50), (30, 13), (50, 2)]
    # Another creator's dashboard doesn't show this title.
    other = await creator(stack, "other@example.com")
    assert (await other.get(DASH)).json()["totals"]["plays"] == 0
    # Staff see it too, among every title.
    assert (await editor.get(DASH)).json()["totals"]["views"] == 1


def test_watched_buckets() -> None:
    # A 100 s cut in twentieths of 5 s: 12 s of play ending at 30 s covers 18-30 s.
    assert watched_buckets(30, 12, 100) == sum(1 << i for i in (3, 4, 5))
    assert watched_buckets(100, 5, 100) == 1 << 19  # the very end
    assert watched_buckets(500, 5, 100) == 1 << 19  # a playhead past the end is clamped
    assert watched_buckets(3, 10, 100) == 1  # play can't start before 0
    assert watched_buckets(30, 0, 100) == 0
    assert watched_buckets(30, 10, 0) == 0


async def test_retention_completion_and_places(stack: Stack, cut: str) -> None:
    pro = await creator(stack)
    await owns("pro@example.com")
    viewer = await stack.signup("vi@example.com", "Vi")
    # Watched all of the 60 s cut, in Lagos.
    whole = (await viewer.post(start_url(OKADA), headers=LAGOS)).json()
    await backdate(whole["session_id"], 35)
    await beat(viewer, whole, qoe={"seq": 1, "played_sec": 30}, position_sec=30)
    await backdate(whole["session_id"], 35)
    await viewer.post(
        f"/api/v1/playback/sessions/{whole['session_id']}/end",
        json={"key": whole["session_key"], "position_sec": 60, "qoe": {"seq": 2, "played_sec": 30}},
    )
    # Skipped to the middle, watched 15 s and left: a view that never reached the end.
    part = (await viewer.post(start_url(OKADA), headers=LAGOS)).json()
    await backdate(part["session_id"], 20)
    await beat(viewer, part, qoe={"seq": 1, "played_sec": 15}, position_sec=45)
    stored = await one(
        "SELECT city, duration_sec, watched_mask FROM playback_sessions WHERE id = :i",
        i=part["session_id"],
    )
    assert stored[0] == "Lagos" and stored[1] == 60
    assert stored[2] == sum(1 << i for i in range(10, 15))  # 30-45 s
    d = (await pro.get(DASH)).json()
    t = d["titles"][0]
    assert t["views"] == 2 and t["completion_rate"] == 0.5
    assert t["retention"][0] == 0.5 and t["retention"][12] == 1 and t["retention"][19] == 0.5
    assert d["places"]["countries"] == [{"country": "NG", "name": "Nigeria", "views": 2}]
    # Two views are too few to name a city: they are counted as other cities.
    assert d["places"]["cities"] == [] and d["places"]["other_city_views"] == 2


async def test_days_follow_the_producer_time_zone(stack: Stack) -> None:
    pro = await creator(stack)
    assert (await pro.get(DASH)).json()["timezone"] == "Africa/Lagos"
    # The time zone is the one set in Settings (with quiet hours).
    r = await pro.put(
        "/api/v1/me/settings", json={"quiet_hours": {"timezone": "Pacific/Kiritimati"}}
    )
    assert r.status_code == 200, r.text
    d = (await pro.get(DASH)).json()
    assert d["timezone"] == "Pacific/Kiritimati"  # UTC+14: always a day ahead of most of Africa
    zone_today = datetime.now(ZoneInfo("Pacific/Kiritimati")).date()
    assert d["until"] == zone_today.isoformat()
    period = Period.of(7, "Africa/Lagos", datetime(2026, 3, 10, 23, 30, tzinfo=UTC))
    # 23:30 UTC is 00:30 the next day in Lagos.
    assert period.today.isoformat() == "2026-03-11"
    assert period.start == datetime(2026, 3, 4, 23, 0, tzinfo=UTC)


async def test_demo_figures_are_kept_apart_and_labelled(
    stack: Stack, cut: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    pro = await creator(stack)
    await owns("pro@example.com")
    monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    get_settings.cache_clear()
    try:
        run = cli.main
        assert await asyncio.to_thread(run, ["seed-demo-dashboard", "ghost@example.com"]) == 1
        bad = ["seed-demo-dashboard", "pro@example.com", "--title", "not-a-title"]
        assert await asyncio.to_thread(run, bad) == 1
        args = ["seed-demo-dashboard", "pro@example.com", "--title", "okada-kings"]
        assert await asyncio.to_thread(run, args) == 0
        assert await asyncio.to_thread(run, args) == 0  # repeatable: replaces, never doubles
    finally:
        get_settings.cache_clear()
    d: dict[str, Any] = (await pro.get(f"{DASH}?days=90")).json()
    assert d["source"] == "demo" and d["scope"] == "own"
    assert d["earnings"]["currency"] == "NGN" and d["earnings"]["amount_kobo"] > 0
    assert [t["title_id"] for t in d["titles"]] == [OKADA]
    assert d["totals"]["views"] == sum(x["views"] for x in d["daily"]) > 0
    assert len(d["scenes"]) == 3 and all(s["end_sec"] - s["start_sec"] == 10 for s in d["scenes"])
    week = (await pro.get(f"{DASH}?days=7")).json()
    assert 0 < week["totals"]["views"] < d["totals"]["views"]
    # The demo covers the audience figures too, and scenes follow the period.
    t = d["titles"][0]
    assert 0 < t["completion_rate"] < 1 and len(t["retention"]) == 20
    assert t["retention"][0] == 1 and t["retention"] == sorted(t["retention"], reverse=True)
    assert d["places"]["countries"][0]["country"] == "NG" and d["places"]["cities"]
    assert sum(s["reactions"] for s in week["scenes"]) < sum(s["reactions"] for s in d["scenes"])
    # Demo figures never touch real viewing.
    assert (await one("SELECT count(*) FROM playback_sessions"))[0] == 0
    # Cleared: back to the live (empty) dashboard.
    monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    get_settings.cache_clear()
    try:
        clear = ["seed-demo-dashboard", "pro@example.com", "--clear"]
        assert await asyncio.to_thread(cli.main, clear) == 0
    finally:
        get_settings.cache_clear()
    after = (await pro.get(DASH)).json()
    assert after["source"] == "live" and after["earnings"] is None


async def test_demo_seeding_needs_published_titles(stack: Stack) -> None:
    await stack.signup("pro@example.com", "Pro")
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        async with async_sessionmaker(engine)() as db:
            with pytest.raises(DemoRefused, match="No published titles"):
                await seed_demo(db, "pro@example.com", [], 4)
    finally:
        await engine.dispose()


async def test_demo_seeding_is_refused_in_production(
    stack: Stack, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in {
        "ENVIRONMENT": "production",
        "SECRET_KEY": "k" * 48,
        "DATA_ENCRYPTION_KEY": "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
        "TURNSTILE_SECRET_KEY": "t",
        "RENDER_KEY": "r" * 40,
        "S3_ACCESS_KEY": "r2-access-key-id",
        "S3_SECRET_KEY": "r2-secret-access-key",
        "MEDIA_TOKEN_KEYS": "k1:" + "m" * 48,
        "LIVEKIT_API_KEY": "APIlivekitkey",
        "LIVEKIT_API_SECRET": "l" * 40,
        "DATABASE_URL": TEST_DATABASE_URL,
    }.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()
    try:
        args = ["seed-demo-dashboard", "pro@example.com"]
        assert await asyncio.to_thread(cli.main, args) == 1
    finally:
        get_settings.cache_clear()
