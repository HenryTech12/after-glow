"""Playback over HTTP (spec 8.7, D-075): who may start, what the player is told, tokens the edge
accepts for this cut only, heartbeats that renew them and re-check the rights, the stream
limit, quality-of-experience batches counted once, resume and the subtitle language. The cut
is published directly here (the encode tests make real ones)."""

import base64
import json
import os
import time
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.integrations import cdn
from app.modules.playback.service import device_name
from tests.conftest import (
    PASSWORD,
    TEST_DATABASE_URL,
    TEST_REDIS_URL,
    Browser,
    Stack,
    make_settings,
    sql,
)
from tests.test_config import DEPLOYED
from tests.test_subtitles_api import ready_cut
from tests.test_uploads_api import OKADA, TEST_BUCKET
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued

_ = (editor, queued)

API = "/api/v1"
KEYS = "k2:second-media-key-0123456789abcdef,k1:first-media-key-0123456789abcdef"
EDGE = "https://media.example.test"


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
        playback_token_seconds=600,
        playback_heartbeat_seconds=60,
        playback_stale_seconds=180,
        playback_stream_limit=2,
        country_header="cf-ipcountry",
        city_header="cf-ipcity",
    )


async def one(statement: str, **params: object) -> Any:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        value = (await conn.execute(text(statement), params)).first()
    await engine.dispose()
    return value


def _stats(avg: int, peak: int) -> dict[str, Any]:
    return {"playlist": "x.m3u8", "init": "i.mp4", "avg_kbps": avg, "peak_kbps": peak}


async def publish(asset_id: str, title_id: str = OKADA, *, av1: bool = False) -> str:
    """The asset published as the title's cut: audio, three H.264 rungs, posters and the
    sprite, as the pipeline leaves them (D-071, D-072). Returns the media prefix."""
    prefix = f"titles/{title_id}/{asset_id}"
    masters = ["master.m3u8", "master_h264.m3u8"] + (["master_av1.m3u8"] if av1 else [])
    extras = {
        "posters": [f"{prefix}/posters/poster_01.jpg"],
        "thumbnails": f"{prefix}/h264_240p/thumbnails.vtt",
        "sprite": {
            "interval_sec": 10,
            "width": 160,
            "height": 90,
            "columns": 10,
            "rows": 10,
            "sheets": 1,
        },
        "masters": masters,
    }
    job = f"job_{asset_id[-10:]}"
    await sql(
        "INSERT INTO processing_jobs (id, title_id, asset_id, stage, progress, ladder, attempts)"
        " VALUES (:j, :t, :a, 'ready', 1, '[]'::jsonb, 1)",
        j=job,
        t=title_id,
        a=asset_id,
    )
    rows: list[tuple[str, str, str, int, int | None, int, int, str | None, dict[str, Any]]] = [
        (
            "audio_0",
            "audio",
            "h264",
            0,
            None,
            0,
            0,
            "mp4a.40.2",
            {"low": _stats(48, 52), "high": _stats(96, 110)},
        ),
        ("h264_240p", "video", "h264", 1, 240, 300, 420, "avc1.42C015", {"plan": {"rung": 240}}),
        ("h264_360p", "video", "h264", 2, 360, 550, 800, "avc1.42C01E", {"plan": {"rung": 360}}),
        ("h264_720p", "video", "h264", 3, 720, 1800, 2600, "avc1.4D401F", {"plan": {"rung": 720}}),
    ]
    if av1:
        rows.append(
            (
                "av1_720p",
                "video",
                "av1",
                4,
                720,
                900,
                1300,
                "av01.0.05M.08",
                {"plan": {"rung": 720}},
            )
        )
    for name, kind, stage, position, height, avg, peak, codec, details in rows:
        await sql(
            "INSERT INTO renditions (id, job_id, asset_id, stage, kind, name, position, codec, "
            "status, progress, attempts, height, avg_kbps, peak_kbps, codec_string, details, "
            "language, label, is_default, finished_at) VALUES (:id, :j, :a, :s, :k, :n, :p, :c, "
            "'done', 1, 1, :h, :avg, :peak, :cs, CAST(:d AS jsonb), :lang, :label, :dflt, now())",
            id=f"r_{name}_{asset_id[-6:]}",
            j=job,
            a=asset_id,
            s=stage,
            k=kind,
            n=name,
            p=position,
            c=stage,
            h=height,
            avg=avg,
            peak=peak,
            cs=codec,
            d=json.dumps(details),
            lang="en" if kind == "audio" else None,
            label="English" if kind == "audio" else None,
            dflt=kind == "audio",
        )
    await sql(
        "UPDATE media_assets SET published_at = now(), media_prefix = :p, "
        "extras = CAST(:x AS jsonb) WHERE id = :a",
        p=prefix,
        x=json.dumps(extras),
        a=asset_id,
    )
    await sql(
        "UPDATE titles SET media_asset_id = :a, duration_sec = 60, intro_start = 5, "
        "intro_end = 20, credits_start = 50 WHERE id = :t",
        a=asset_id,
        t=title_id,
    )
    return prefix


@pytest.fixture
async def cut(editor: Browser, queued: list[str]) -> str:
    """OKADA (16+, every territory, guest playback allowed) with a published cut."""
    return await publish(await ready_cut(editor))


def start_url(title: str = OKADA) -> str:
    return f"{API}/playback/{title}"


async def start(b: Browser, title: str = OKADA, country: str = "NG", **kw: Any) -> Any:
    return await b.post(start_url(title), headers={"cf-ipcountry": country}, **kw)


async def beat(b: Browser, s: dict[str, Any], country: str = "NG", **body: Any) -> Any:
    return await b.post(
        f"{API}/playback/sessions/{s['session_id']}/heartbeat",
        json={"key": s["session_key"], **body},
        headers={"cf-ipcountry": country},
    )


async def once(b: Browser) -> dict[str, Any]:
    """Starts playback and stops it again, so the next start is not a second screen."""
    r = await start(b)
    assert r.status_code == 200, r.text
    s: dict[str, Any] = r.json()
    await b.post(f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]})
    return s


def code(r: Any) -> str:
    return str(r.json()["error"]["code"])


async def test_a_viewer_starts_playback_with_edge_urls_for_this_cut_only(
    stack: Stack, cut: str
) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await start(viewer)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    s = r.json()
    token = s["token"]
    assert s["sources"] == [
        {
            "codec": "h264",
            "url": f"{EDGE}/m/{token}/{cut}/master_h264.m3u8",
            "codecs": "avc1.4D401F,mp4a.40.2",
        }
    ]
    # What an hour costs is the video and its audio (low audio up to 360p).
    assert [(x["height"], x["average_bps"], x["peak_bps"]) for x in s["renditions"]] == [
        (240, 348_000, 472_000),
        (360, 598_000, 852_000),
        (720, 1_896_000, 2_710_000),
    ]
    assert s["markers"] == {"intro": [5, 20], "recap": None, "credits_start": 50}
    assert s["thumbnails"]["sheets"] == [f"{EDGE}/m/{token}/{cut}/h264_240p/sprite_001.jpg"]
    assert s["thumbnails"]["count"] == 6
    assert s["poster_url"] == f"{EDGE}/m/{token}/{cut}/posters/poster_01.jpg"
    assert s["audio_tracks"] == [{"language": "en", "label": "English"}]
    assert s["heartbeat_sec"] == 60
    assert s["resume_position_sec"] is None
    assert s["preferences"] == {"subtitle_language": None}
    # The token is signed with the first key, for this cut's prefix and session, ~10 minutes.
    body_b64 = token.split(".")[0]
    payload = json.loads(base64.urlsafe_b64decode(body_b64 + "=" * (-len(body_b64) % 4)))
    assert payload["k"] == "k2"
    assert payload["p"] == cut
    assert payload["s"] == s["session_id"]
    assert 590 <= payload["e"] - time.time() <= 600
    # A free account: the edge serves rungs up to 720p only (D-110).
    assert payload["h"] == 720
    assert (s["max_height"], s["premium"]) == (720, False)
    assert token == cdn.sign(
        "k2", KEYS.split(",")[0].split(":")[1], cut, s["session_id"], payload["e"], 720
    )
    row = await one(
        "SELECT device, territory, user_id IS NOT NULL FROM playback_sessions WHERE id = :i",
        i=s["session_id"],
    )
    assert tuple(row) == ("Chrome on Android", "NG", True)


async def test_av1_is_offered_as_its_own_ladder_once_complete(
    stack: Stack, editor: Browser, queued: list[str]
) -> None:
    prefix = await publish(await ready_cut(editor), av1=True)
    s = (await start(await stack.signup("vi@example.com", "Vi"))).json()
    assert [(x["codec"], x["url"].rsplit("/", 1)[1]) for x in s["sources"]] == [
        ("h264", "master_h264.m3u8"),
        ("av1", "master_av1.m3u8"),
    ]
    assert s["sources"][1]["url"].endswith(f"{prefix}/master_av1.m3u8")
    assert ("av1", 720, 996_000) in [
        (x["codec"], x["height"], x["average_bps"]) for x in s["renditions"]
    ]


async def test_the_catalogue_rule_decides_playback(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    # Territory: a licence for Ghana only.
    await sql("UPDATE licences SET territory_mode = 'allow' WHERE title_id = :t", t=OKADA)
    await sql("INSERT INTO licence_territories (title_id, country) VALUES (:t, 'GH')", t=OKADA)
    r = await start(viewer, country="NG")
    assert (r.status_code, code(r)) == (403, "TITLE_NOT_AVAILABLE_IN_REGION")
    assert (await start(viewer, country="GH")).status_code == 200
    await sql("DELETE FROM licence_territories WHERE title_id = :t", t=OKADA)
    await sql("UPDATE licences SET territory_mode = 'deny' WHERE title_id = :t", t=OKADA)
    # Licence window over.
    await sql("UPDATE licences SET ends_at = now() - interval '1 day' WHERE title_id = :t", t=OKADA)
    r = await start(viewer)
    assert r.status_code == 404
    await sql(
        "UPDATE licences SET ends_at = now() + interval '1 year' WHERE title_id = :t", t=OKADA
    )
    # Age: a kids profile (ceiling 10) cannot start a 16+ title.
    kid = (
        await viewer.post(f"{API}/profiles", json={"name": "Tolu", "avatar": "sea", "kids": True})
    ).json()
    await viewer.post(f"{API}/profiles/{kid['id']}/select")
    r = await start(viewer)
    assert (r.status_code, code(r)) == (403, "TITLE_AGE_RESTRICTED")
    # Unknown or unpublished.
    assert code(await start(viewer, "ttl_nope")) == "TITLE_NOT_FOUND"


async def test_drm_guests_and_account_state(stack: Stack, cut: str) -> None:
    guest = await stack.browser()
    # Guests play titles whose licence allows it…
    assert (await start(guest)).status_code == 200
    await sql("UPDATE licences SET guest_playback = false WHERE title_id = :t", t=OKADA)
    r = await start(guest)
    assert (r.status_code, code(r)) == (401, "GUEST_NOT_ALLOWED")
    viewer = await stack.signup("vi@example.com", "Vi")
    assert (await start(viewer)).status_code == 200
    # …DRM titles never play on the web yet…
    await sql("UPDATE licences SET drm_required = true WHERE title_id = :t", t=OKADA)
    r = await start(viewer)
    assert (r.status_code, code(r)) == (403, "DRM_REQUIRED")
    assert "Android" in r.json()["error"]["message"]
    await sql("UPDATE licences SET drm_required = false WHERE title_id = :t", t=OKADA)
    # …and accounts must be in good standing. (An account set for deletion is signed out
    # everywhere, so it plays only what a guest may; the service checks it again anyway.)
    await sql("UPDATE users SET delete_after = now() + interval '7 days'")
    assert code(await start(viewer)) == "GUEST_NOT_ALLOWED"
    await sql("UPDATE users SET delete_after = NULL, email_verified_at = NULL")
    assert code(await start(viewer)) == "EMAIL_NOT_VERIFIED"


async def test_no_published_cut_and_episodes(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    other = await one(
        "SELECT id FROM titles WHERE media_asset_id IS NULL AND kind = 'movie' "
        "AND min_age = 0 LIMIT 1"
    )
    r = await start(viewer, other[0])
    assert (r.status_code, code(r)) == (409, "VIDEO_NOT_READY")
    r = await start(viewer, json={"episode_id": "ep_nope"})
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")


async def test_starting_needs_the_csrf_token(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    viewer.send_csrf = False
    r = await start(viewer)
    assert (r.status_code, code(r)) == (403, "CSRF_FAILED")


async def test_heartbeats_renew_the_token_and_recheck_rights(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer)).json()
    r = await beat(viewer, s, position_sec=12)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    renewed = r.json()
    assert renewed["token"] != s["token"] or renewed["expires_at"] >= s["expires_at"]
    assert renewed["heartbeat_sec"] == 60
    # A wrong key, another session's id, another account: as if it never existed.
    wrong = dict(s, session_key="x" * 32)
    assert code(await beat(viewer, wrong)) == "PLAYBACK_SESSION_NOT_FOUND"
    thief = await stack.signup("th@example.com", "Th")
    assert code(await beat(thief, s)) == "PLAYBACK_SESSION_NOT_FOUND"
    assert (
        await viewer.post(f"{API}/playback/sessions/ps_bad/heartbeat", json={"key": "x" * 32})
    ).status_code == 422
    # Rights withdrawn mid-film: the next heartbeat refuses and ends the session.
    await sql("UPDATE licences SET territory_mode = 'allow' WHERE title_id = :t", t=OKADA)
    await sql("INSERT INTO licence_territories (title_id, country) VALUES (:t, 'GH')", t=OKADA)
    r = await beat(viewer, s)
    assert code(r) == "TITLE_NOT_AVAILABLE_IN_REGION"
    row = await one("SELECT end_reason FROM playback_sessions WHERE id = :i", i=s["session_id"])
    assert row[0] == "refused"
    assert code(await beat(viewer, s, country="GH")) == "PLAYBACK_SESSION_NOT_FOUND"


async def test_heartbeats_and_ends_need_no_csrf(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer)).json()
    viewer.send_csrf = False
    assert (await beat(viewer, s)).status_code == 200
    r = await viewer.post(
        f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]}
    )
    assert r.status_code == 204


async def test_an_end_sent_as_a_beacon_frees_the_screen(stack: Stack, cut: str) -> None:
    """navigator.sendBeacon sends text/plain (no preflight): the body is still read as JSON."""
    viewer = await stack.signup("vi@example.com", "Vi")
    first = (await start(viewer)).json()
    second = (await start(viewer)).json()
    assert (await start(viewer)).json()["error"]["code"] == "STREAM_LIMIT"
    viewer.send_csrf = False
    url = f"{API}/playback/sessions/{first['session_id']}/end"
    plain = {"Content-Type": "text/plain;charset=UTF-8"}
    # Not JSON, or without the key: refused, the stream stays.
    r = await viewer.post(url, content=b"key=nope", headers=plain)
    assert r.status_code == 422
    r = await viewer.post(url, content=json.dumps({"qoe": None}).encode(), headers=plain)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    r = await viewer.post(url, content=b"x" * 20_000, headers=plain)
    assert r.status_code == 422
    body = json.dumps({"key": first["session_key"], "qoe": None}).encode()
    r = await viewer.post(url, content=body, headers=plain)
    assert r.status_code == 204
    viewer.send_csrf = True
    third = await start(viewer)
    assert third.status_code == 200
    for s in (second, third.json()):
        await viewer.post(
            f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]}
        )


async def test_the_stream_limit(stack: Stack, cut: str) -> None:
    phone = await stack.signup("vi@example.com", "Vi")
    laptop = await stack.browser(user_agent="Mozilla/5.0 (Windows NT 10.0) Firefox/133.0")
    tv = await stack.browser(user_agent="Mozilla/5.0 (Macintosh; Mac OS X 14) Safari/605.1")
    for b in (laptop, tv):
        await b.post(f"{API}/auth/login", json={"email": "vi@example.com", "password": PASSWORD})
    first = (await start(phone)).json()
    assert (await start(laptop)).status_code == 200
    r = await start(tv)
    assert (r.status_code, code(r)) == (409, "STREAM_LIMIT")
    err = r.json()["error"]
    assert err["details"]["limit"] == 2
    assert [p["device"] for p in err["details"]["playing"]] == [
        "Chrome on Android",
        "Firefox on Windows",
    ]
    assert "already watching on 2 screens" in err["message"]
    # Stopping one frees its slot at once.
    r = await phone.post(
        f"{API}/playback/sessions/{first['session_id']}/end", json={"key": first["session_key"]}
    )
    assert r.status_code == 204
    third = await start(tv)
    assert third.status_code == 200
    # A screen that goes quiet stops counting after PLAYBACK_STALE_SECONDS; if others took
    # the slots meanwhile, its next heartbeat says so.
    redis = Redis.from_url(TEST_REDIS_URL)
    user = (await one("SELECT id FROM users WHERE email = 'vi@example.com'"))[0]
    await redis.zadd(f"streams:{user}", {third.json()["session_id"]: time.time() - 400})
    await redis.aclose()
    again = (await start(phone)).json()
    assert "session_id" in again
    r = await beat(tv, third.json())
    assert code(r) == "STREAM_LIMIT"
    # Guests have no account to count against.
    guests = [await stack.browser() for _ in range(3)]
    for g in guests:
        assert (await start(g)).status_code == 200


async def test_a_long_pause_frees_the_screen(stack: Stack, cut: str) -> None:
    phone = await stack.signup("pa@example.com", "Pa")
    laptop = await stack.browser(user_agent="Mozilla/5.0 (Windows NT 10.0) Firefox/133.0")
    tv = await stack.browser(user_agent="Mozilla/5.0 (Macintosh; Mac OS X 14) Safari/605.1")
    for b in (laptop, tv):
        await b.post(f"{API}/auth/login", json={"email": "pa@example.com", "password": PASSWORD})
    paused = (await start(phone)).json()
    assert (await start(laptop)).status_code == 200
    # A short pause keeps the screen.
    r = await beat(phone, paused, playing=False)
    assert (r.status_code, r.json()["holds_screen"]) == (200, True)
    assert code(await start(tv)) == "STREAM_LIMIT"
    # Paused for PLAYBACK_PAUSED_RELEASE_SECONDS (20 min by default): the next heartbeat gives
    # the screen back, and the session stays open with a fresh token.
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.set(f"streams:paused:{paused['session_id']}", time.time() - 1201)
    r = await beat(phone, paused, playing=False)
    assert r.status_code == 200
    assert r.json()["holds_screen"] is False and r.json()["token"]
    # Another device may now play.
    taken = await start(tv)
    assert taken.status_code == 200
    # Pressing play on the paused phone claims a screen: none is free, so it is told why.
    r = await beat(phone, paused, playing=True)
    assert code(r) == "STREAM_LIMIT"
    assert "already watching on 2 screens" in r.json()["error"]["message"]
    # Once a screen is free, a new session plays.
    await tv.post(
        f"{API}/playback/sessions/{taken.json()['session_id']}/end",
        json={"key": taken.json()["session_key"]},
    )
    again = (await start(phone)).json()
    # Released then resumed with a screen free: the same session plays on.
    await redis.set(f"streams:paused:{again['session_id']}", time.time() - 1201)
    assert (await beat(phone, again, playing=False)).json()["holds_screen"] is False
    r = await beat(phone, again, playing=True)
    assert (r.status_code, r.json()["holds_screen"]) == (200, True)
    assert await redis.get(f"streams:paused:{again['session_id']}") is None
    user = (await one("SELECT id FROM users WHERE email = 'pa@example.com'"))[0]
    assert again["session_id"].encode() in await redis.zrange(f"streams:{user}", 0, -1)
    await redis.aclose()


async def test_qoe_batches_count_once(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer)).json()
    batch = {
        "seq": 1,
        "codec": "h264",
        "startup_ms": 1450,
        "start_height": 360,
        "max_height": 720,
        "played_sec": 55,
        "rebuffer_sec": 1.5,
        "rebuffer_count": 1,
        "bits": 55 * 900_000,
        "errors": [{"at": 30, "code": "fragLoadError", "fatal": False}],
    }
    assert (await beat(viewer, s, qoe=batch)).status_code == 200
    assert (await beat(viewer, s, qoe=batch)).status_code == 200  # a retry: counted once
    later = {
        "seq": 2,
        "played_sec": 5,
        "bits": 5 * 1_800_000,
        "max_height": 480,
        "startup_ms": 9999,
    }
    r = await viewer.post(
        f"{API}/playback/sessions/{s['session_id']}/end",
        json={"key": s["session_key"], "qoe": later},
    )
    assert r.status_code == 204
    row = await one(
        "SELECT codec, startup_ms, start_height, max_height, played_seconds, rebuffer_seconds, "
        "rebuffer_count, bits_played, error_count, errors, end_reason, ended_at IS NOT NULL "
        "FROM playback_sessions WHERE id = :i",
        i=s["session_id"],
    )
    assert tuple(row) == (
        "h264",
        1450,
        360,
        720,
        60.0,
        1.5,
        1,
        55 * 900_000 + 5 * 1_800_000.0,
        1,
        [{"at": 30.0, "code": "fragLoadError", "fatal": False}],
        "ended",
        True,
    )
    # Bad batches are refused whole.
    s2 = (await start(viewer)).json()
    for bad in (
        {"seq": 0},
        {"seq": 1, "played_sec": -1},
        {"seq": 1, "codec": "vp9"},
        {"seq": 1, "errors": [{"at": 1, "code": "<script>"}]},
    ):
        assert (await beat(viewer, s2, qoe=bad)).status_code == 422, bad


async def test_resume_and_subtitle_language(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await viewer.put(
        f"{API}/me/progress",
        json={
            "title_id": OKADA,
            "slug": "okada-kings",
            "kind": "movie",
            "episode": None,
            "next_episode": None,
            "position_sec": 1234.5,
            "duration_sec": 6720,
            "finished": False,
            "updated_at": "2026-12-27T10:00:00Z",
            "episodes": {},
        },
    )
    assert r.status_code == 200, r.text
    assert (await once(viewer))["resume_position_sec"] == 1234.5
    r = await viewer.put(f"{API}/me/playback-preferences", json={"subtitle_language": "yo"})
    assert r.json() == {"subtitle_language": "yo"}
    assert (await once(viewer))["preferences"] == {"subtitle_language": "yo"}
    await viewer.put(f"{API}/me/playback-preferences", json={"subtitle_language": "off"})
    assert (await once(viewer))["preferences"]["subtitle_language"] == "off"
    r = await viewer.put(f"{API}/me/playback-preferences", json={"subtitle_language": "Klingon!"})
    assert r.status_code == 422
    guest = await stack.browser()
    r = await guest.put(f"{API}/me/playback-preferences", json={"subtitle_language": "yo"})
    assert r.status_code == 401
    assert (await start(guest)).json()["resume_position_sec"] is None


async def test_only_ready_subtitles_are_served(stack: Stack, cut: str) -> None:
    asset = cut.rsplit("/", 1)[1]
    for tid, origin, status, key, lang, label in (
        ("sub_up", "upload", "ready", f"{cut}/subtitles/sub_up-v1.vtt", "en", "English"),
        ("sub_rv", "auto", "ready", f"{cut}/subtitles/sub_rv-v3.vtt", "yo", "Yorùbá"),
        ("sub_dr", "auto", "draft", None, "ha", "Hausa (auto)"),
        ("sub_wd", "upload", "failed", None, "fr", "French"),
    ):
        await sql(
            "INSERT INTO subtitle_tracks (id, title_id, asset_id, origin, language, label, "
            "status, progress, attempts, cue_count, version, vtt_key, audio_order) VALUES "
            "(:id, :t, :a, :o, :l, :lb, :s, 1, 1, 2, 1, :k, CAST(:ao AS smallint))",
            id=tid,
            t=OKADA,
            a=asset,
            o=origin,
            ao={"sub_rv": 0, "sub_dr": 1}.get(tid),
            l=lang,
            lb=label,
            s=status,
            k=key,
        )
    s = (await start(await stack.browser())).json()
    token = s["token"]
    assert s["subtitles"] == [
        {
            "id": "sub_up",
            "language": "en",
            "label": "English",
            "source": "official",
            "url": f"{EDGE}/m/{token}/{cut}/subtitles/sub_up-v1.vtt",
        },
        {
            "id": "sub_rv",
            "language": "yo",
            "label": "Yorùbá",
            "source": "reviewed",
            "url": f"{EDGE}/m/{token}/{cut}/subtitles/sub_rv-v3.vtt",
        },
    ]


def test_device_names() -> None:
    assert device_name("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537") == (
        "Chrome on Android"
    )
    assert device_name("Mozilla/5.0 (iPhone; CPU iPhone OS 18) Safari/604.1") == "Safari on iPhone"
    assert device_name("Mozilla/5.0 (Windows NT 10.0) Chrome/130 Edg/130") == "Edge on Windows"
    assert device_name("curl/8") == "A browser"


def test_the_shared_token_vector() -> None:
    """The API signs exactly what the edge's own tests verify (infra/media-edge)."""
    from pathlib import Path

    v = json.loads((Path(__file__).parents[2] / "infra/media-edge/test-vector.json").read_text())
    kid, secret = cdn.parse_keys(v["keys"])[0]
    assert cdn.sign(kid, secret, v["prefix"], v["session"], v["expires_at"]) == v["token"]
    capped = v["capped"]
    assert (
        cdn.sign(kid, secret, v["prefix"], v["session"], v["expires_at"], capped["max_height"])
        == capped["token"]
    )


def test_playback_settings_are_checked() -> None:
    for bad in (
        {"media_token_keys": ""},
        {"media_token_keys": "BAD KID:secret-0123456789abcdef"},
        {"playback_token_seconds": 60},
        {"playback_heartbeat_seconds": 400},
        {"playback_stale_seconds": 70},
        {"playback_stream_limit": 0},
    ):
        with pytest.raises(ValueError, match=r"MEDIA_TOKEN_KEYS|PLAYBACK_"):
            make_settings(**bad)
    deployed = {k: v for k, v in DEPLOYED.items() if k != "media_token_keys"}
    with pytest.raises(ValueError, match="MEDIA_TOKEN_KEYS must be set"):
        make_settings(**deployed)
    with pytest.raises(ValueError, match="32\\+ random"):
        make_settings(**deployed, media_token_keys="k1:only-sixteen-chars")
    assert make_settings(**deployed, media_token_keys=KEYS).media_keys[0][0] == "k2"
    with pytest.raises(ValueError, match="PLAYBACK_PAUSED_RELEASE_SECONDS"):
        make_settings(playback_paused_release_seconds=60)


async def test_native_hls_gets_a_token_for_the_whole_film(stack: Stack, cut: str) -> None:
    viewer = await stack.signup("vi@example.com", "Vi")
    s = await once(viewer)
    assert 590 <= _expires_in(s["token"]) <= 600
    r = await start(viewer, json={"engine": "native"})
    # A 60-second cut: the film plus an hour of pauses.
    assert 3655 <= _expires_in(r.json()["token"]) <= 3660
    assert (await start(viewer, json={"engine": "flash"})).status_code == 422


def _expires_in(token: str) -> float:
    body = token.split(".")[0]
    return float(json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))["e"]) - (
        time.time()
    )
