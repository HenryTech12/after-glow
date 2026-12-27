"""Episodes with their own cuts and release times (Increment 9b, D-079): what viewers see of a
series (drafts hidden, scheduled episodes listed as coming), Studio releases (editors on a title
viewers can see, a ready cut first, a future time to schedule), season edits that keep each
episode's id, release and cut, uploads aimed at an episode, playback of an episode's own cut
with its markers, resume and the next episode, heartbeats that stop a withdrawn episode, the
scheduler, and episode circles that open with the episode. An allow and a deny case for each
rule."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.redis import create_redis
from app.modules.catalogue.schedule import tick
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, make_settings, sql
from tests.test_catalogue_studio_api import staff
from tests.test_playback_api import API, beat, code, one, publish, start
from tests.test_playback_api import settings as settings
from tests.test_uploads_api import DATA, S, body, complete, put_parts
from tests.test_uploads_api import editor as editor
from tests.test_uploads_api import queued as queued

_ = (editor, queued, settings)

# Every test here uploads or may: `queued` makes the test buckets and records the worker's jobs.
pytestmark = pytest.mark.usefixtures("queued")

KANO = "ttl_0bc97af"  # kano-to-cairo: a series, all ages, guest playback, every territory


async def episodes() -> list[tuple[str, int, int]]:
    """(id, season, number) of Kano to Cairo's episodes, in order."""
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT e.id, s.number, e.number FROM episodes e JOIN seasons s "
                    "ON s.id = e.season_id WHERE s.title_id = :t ORDER BY s.number, e.number"
                ),
                {"t": KANO},
            )
        ).all()
    await engine.dispose()
    return [(r[0], r[1], r[2]) for r in rows]


async def episode_cut(b: Browser, episode_id: str) -> str:
    """An episode's upload, checked: returns its asset id."""
    r = await b.post(f"{S}/uploads", json=body(KANO, DATA, episode_id=episode_id))
    assert r.status_code == 201, r.text
    assert r.json()["episode_id"] == episode_id
    u = r.json()
    etags = await put_parts(b, u["id"], DATA)
    done = await complete(b, u["id"], DATA, etags, key=f"k-{episode_id}")
    assert done.status_code == 200, done.text
    asset = await one(
        "SELECT id FROM media_assets WHERE episode_id = :e ORDER BY created_at DESC",
        e=episode_id,
    )
    await sql(
        "UPDATE media_assets SET status = 'ready', duration_sec = 60, probe = '{}'::jsonb "
        "WHERE id = :a",
        a=asset[0],
    )
    return str(asset[0])


async def publish_episode(b: Browser, episode_id: str) -> str:
    """The episode's cut published, as the pipeline leaves it (D-079): the episode plays it,
    the series itself has no cut of its own."""
    asset = await episode_cut(b, episode_id)
    await publish(asset, KANO)
    await sql("UPDATE titles SET media_asset_id = NULL WHERE id = :t", t=KANO)
    await sql(
        "UPDATE episodes SET media_asset_id = :a, duration_sec = 61, video_ready_at = now(), "
        "intro_start = 3, intro_end = 9, recap_start = NULL, recap_end = NULL, "
        "credits_start = 55 WHERE id = :e",
        a=asset,
        e=episode_id,
    )
    return asset


def detail_episodes(detail: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {e["id"]: e for s in detail["seasons"] for e in s["episodes"]}


async def release(b: Browser, episode_id: str, status: str, publish_at: str | None = None) -> Any:
    return await b.put(
        f"{S}/titles/{KANO}/episodes/{episode_id}/release",
        json={"status": status, "publish_at": publish_at},
    )


def soon(hours: float = 1) -> str:
    return (datetime.now(UTC) + timedelta(hours=hours)).isoformat()


# ---- What viewers see -----------------------------------------------------------------------


async def test_drafts_are_hidden_and_scheduled_episodes_are_listed_as_coming(
    stack: Stack, editor: Browser
) -> None:
    eps = await episodes()
    first, second, third = eps[0][0], eps[1][0], eps[2][0]
    at = datetime.now(UTC) + timedelta(days=2)
    await sql("UPDATE episodes SET status = 'draft' WHERE id = :e", e=second)
    await sql(
        "UPDATE episodes SET status = 'scheduled', publish_at = :p WHERE id = :e", p=at, e=third
    )
    guest = await stack.browser()
    listed = detail_episodes((await guest.get(f"{API}/titles/{KANO}")).json())
    assert second not in listed
    assert listed[first]["releases_at"] is None
    assert listed[third]["releases_at"].startswith(at.strftime("%Y-%m-%dT%H:%M"))

    # A season whose episodes are all drafts is not shown at all.
    await sql(
        "INSERT INTO seasons (id, title_id, number, year) VALUES (gen_random_uuid(), :t, 2, 2027)",
        t=KANO,
    )
    await sql(
        "INSERT INTO episodes (id, season_id, number, title, synopsis, runtime_min, status) "
        "SELECT 'ep_s2draft', id, 1, 'Later', '', 40, 'draft' FROM seasons "
        "WHERE title_id = :t AND number = 2",
        t=KANO,
    )
    redis = create_redis(make_settings())
    await redis.flushdb()
    await redis.aclose()
    detail = (await guest.get(f"{API}/titles/{KANO}")).json()
    assert [s["number"] for s in detail["seasons"]] == [1]


async def test_the_scheduler_publishes_due_episodes(editor: Browser) -> None:
    eid = (await episodes())[0][0]
    await sql(
        "UPDATE episodes SET status = 'scheduled', publish_at = now() - interval '1 minute' "
        "WHERE id = :e",
        e=eid,
    )
    engine = create_async_engine(TEST_DATABASE_URL)
    redis = create_redis(make_settings())
    assert await tick(async_sessionmaker(engine, expire_on_commit=False), redis) == {
        "published": 0,
        "episodes": 1,
    }
    await redis.aclose()
    await engine.dispose()
    assert (await one("SELECT status FROM episodes WHERE id = :e", e=eid))[0] == "published"
    logged = await one(
        "SELECT details->>'episode' FROM audit_logs WHERE action = 'episode.published_on_schedule'"
    )
    assert logged[0] == eid


# ---- Studio releases ------------------------------------------------------------------------


async def test_an_episode_is_released_once_its_cut_is_ready(editor: Browser) -> None:
    eid = (await episodes())[0][0]
    await sql("UPDATE episodes SET status = 'draft' WHERE id = :e", e=eid)
    r = await release(editor, eid, "published")
    assert (r.status_code, code(r)) == (422, "VIDEO_NOT_READY")
    await publish_episode(editor, eid)
    r = await release(
        editor, eid, "scheduled", (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    )
    assert r.status_code == 422
    r = await release(editor, eid, "scheduled", soon())
    assert r.status_code == 200, r.text
    mine = detail_episodes(r.json())[eid]
    assert (mine["status"], mine["video"], mine["duration_sec"]) == ("scheduled", "ready", 61)
    r = await release(editor, eid, "published")
    assert detail_episodes(r.json())[eid]["publish_at"] is None
    logged = await one(
        "SELECT details->>'status' FROM audit_logs WHERE action = 'episode.release' "
        "ORDER BY created_at DESC LIMIT 1"
    )
    assert logged[0] == "published"
    r = await editor.put(f"{S}/titles/{KANO}/episodes/ep_nope/release", json={"status": "draft"})
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")


async def test_only_editors_change_releases_on_a_title_viewers_can_see(
    stack: Stack, editor: Browser
) -> None:
    eid = (await episodes())[0][0]
    creator = await staff(stack, "maker@example.com", "creator")
    r = await creator.put(f"{S}/titles/{KANO}/episodes/{eid}/release", json={"status": "draft"})
    assert r.status_code in (403, 404)
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await viewer.put(f"{S}/titles/{KANO}/episodes/{eid}/release", json={"status": "draft"})
    assert r.status_code == 403

    # On their own series, not yet out, a creator plans releases (drafts here: no cut yet).
    t = (await creator.post(f"{S}/titles", json={"title": "Eko Rain", "kind": "series"})).json()
    r = await creator.patch(
        f"{S}/titles/{t['id']}",
        json={
            "seasons": [
                {"number": 1, "episodes": [{"number": 1, "title": "Rain", "runtime_min": 30}]}
            ]
        },
    )
    ep = r.json()["seasons"][0]["episodes"][0]
    assert (ep["status"], ep["video"]) == ("draft", "none")
    r = await creator.put(
        f"{S}/titles/{t['id']}/episodes/{ep['id']}/release", json={"status": "draft"}
    )
    assert r.status_code == 200, r.text


async def test_season_edits_keep_ids_releases_and_cuts(editor: Browser) -> None:
    eps = await episodes()
    first, second = eps[0][0], eps[1][0]
    await publish_episode(editor, first)
    studio = (await editor.get(f"{S}/titles/{KANO}")).json()
    seasons = studio["seasons"]
    # Swap the first two episodes' numbers, give the first episode its own markers, add one.
    s1 = seasons[0]["episodes"]
    s1[0]["number"], s1[1]["number"] = s1[1]["number"], s1[0]["number"]
    s1[0]["markers"] = {"intro": [2, 8], "recap": None, "credits_start": 50}
    s1.append({"number": 99, "title": "Bonus", "runtime_min": 12})
    for s in seasons:
        for e in s["episodes"]:
            for out_only in ("status", "publish_at", "video", "job_id", "duration_sec"):
                e.pop(out_only, None)
    r = await editor.patch(f"{S}/titles/{KANO}", json={"seasons": seasons})
    assert r.status_code == 200, r.text
    after = detail_episodes(r.json())
    assert after[first]["number"] == 2 and after[second]["number"] == 1
    assert after[first]["video"] == "ready" and after[first]["status"] == "published"
    assert after[first]["markers"] == {"intro": [2, 8], "recap": None, "credits_start": 50}
    bonus = next(e for e in after.values() if e["title"] == "Bonus")
    assert (bonus["status"], bonus["video"]) == ("draft", "none")

    # An episode with a video is not removed; one without is.
    keep = [e for e in r.json()["seasons"][0]["episodes"] if e["id"] != first]
    trimmed = [{"number": 1, "episodes": keep}, *r.json()["seasons"][1:]]
    r2 = await editor.patch(f"{S}/titles/{KANO}", json={"seasons": trimmed})
    assert (r2.status_code, code(r2)) == (409, "STATUS_CONFLICT")
    without_bonus = [
        {**s, "episodes": [e for e in s["episodes"] if e["id"] != bonus["id"]]}
        for s in r.json()["seasons"]
    ]
    r3 = await editor.patch(f"{S}/titles/{KANO}", json={"seasons": without_bonus})
    assert r3.status_code == 200, r3.text
    assert bonus["id"] not in detail_episodes(r3.json())


# ---- Uploads ---------------------------------------------------------------------------------


async def test_uploads_to_a_series_name_one_of_its_episodes(editor: Browser) -> None:
    r = await editor.post(f"{S}/uploads", json=body(KANO, DATA))
    assert (r.status_code, code(r)) == (422, "UPLOAD_EPISODE")
    other = await one(
        "SELECT e.id FROM episodes e JOIN seasons s ON s.id = e.season_id "
        "WHERE s.title_id <> :t LIMIT 1",
        t=KANO,
    )
    r = await editor.post(f"{S}/uploads", json=body(KANO, DATA, episode_id=other[0]))
    assert (r.status_code, code(r)) == (422, "UPLOAD_EPISODE")
    film = await one("SELECT id FROM titles WHERE kind = 'movie' LIMIT 1")
    r = await editor.post(f"{S}/uploads", json=body(film[0], DATA, episode_id=other[0]))
    assert (r.status_code, code(r)) == (422, "UPLOAD_EPISODE")

    eid, season, number = (await episodes())[0]
    asset = await episode_cut(editor, eid)
    jobs = (await editor.get(f"{S}/jobs")).json()["items"]
    mine = next(j for j in jobs if j["title_id"] == KANO)
    assert mine["episode"] == {
        "id": eid,
        "season": season,
        "number": number,
        "title": mine["episode"]["title"],
    }
    assert asset
    studio = (await editor.get(f"{S}/titles/{KANO}")).json()
    assert detail_episodes(studio)[eid]["video"] == "processing"


# ---- Playback -------------------------------------------------------------------------------


async def test_an_episode_plays_its_own_cut(stack: Stack, editor: Browser) -> None:
    eps = await episodes()
    (first, s1, n1), (second, _, n2) = eps[0], eps[1]
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await start(viewer, KANO)
    assert (r.status_code, code(r)) == (409, "VIDEO_NOT_READY")
    asset = await publish_episode(editor, first)

    # No episode named: the first one out.
    r = await start(viewer, KANO)
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["episode"]["id"] == first and (s["episode"]["season"], s["episode"]["number"]) == (
        s1,
        n1,
    )
    assert s["duration_sec"] == 61
    assert s["markers"] == {"intro": [3, 9], "recap": None, "credits_start": 55}
    assert f"/titles/{KANO}/{asset}/" in s["sources"][0]["url"]
    # The next episode has no cut yet: no up-next card.
    assert s["next_episode"] is None
    await viewer.post(
        f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]}
    )

    await publish_episode(editor, second)
    r = await start(viewer, KANO, json={"episode_id": first})
    nxt = r.json()["next_episode"]
    assert (nxt["id"], nxt["number"]) == (second, n2)
    s = r.json()
    await viewer.post(
        f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]}
    )

    # Films take no episode.
    r = await start(viewer, json={"episode_id": first})
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")


async def test_drafts_and_episodes_not_yet_out_do_not_play(stack: Stack, editor: Browser) -> None:
    eps = await episodes()
    first, second, third = eps[0][0], eps[1][0], eps[2][0]
    await publish_episode(editor, first)
    viewer = await stack.signup("vi@example.com", "Vi")
    await sql("UPDATE episodes SET status = 'draft' WHERE id = :e", e=second)
    r = await start(viewer, KANO, json={"episode_id": second})
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")
    at = datetime.now(UTC) + timedelta(days=1)
    await sql(
        "UPDATE episodes SET status = 'scheduled', publish_at = :p WHERE id = :e", p=at, e=third
    )
    r = await start(viewer, KANO, json={"episode_id": third})
    assert (r.status_code, code(r)) == (409, "EPISODE_NOT_RELEASED")
    assert r.json()["error"]["details"]["releases_at"].startswith(at.strftime("%Y-%m-%dT%H:%M"))
    # Out but without a cut of its own.
    fourth = eps[3][0]
    r = await start(viewer, KANO, json={"episode_id": fourth})
    assert (r.status_code, code(r)) == (409, "VIDEO_NOT_READY")
    assert "episode" in r.json()["error"]["message"]
    # Its time passed: it plays (no scheduler run needed).
    await publish_episode(editor, third)
    await sql("UPDATE episodes SET publish_at = now() - interval '1 second' WHERE id = :e", e=third)
    r = await start(viewer, KANO, json={"episode_id": third})
    assert r.status_code == 200, r.text


async def test_a_withdrawn_episode_stops_at_the_next_heartbeat(
    stack: Stack, editor: Browser
) -> None:
    first = (await episodes())[0][0]
    await publish_episode(editor, first)
    viewer = await stack.signup("vi@example.com", "Vi")
    s = (await start(viewer, KANO, json={"episode_id": first})).json()
    assert (await beat(viewer, s)).status_code == 200
    stored = await one("SELECT episode_id FROM playback_sessions WHERE id = :s", s=s["session_id"])
    assert stored[0] == first
    await sql("UPDATE episodes SET status = 'draft' WHERE id = :e", e=first)
    r = await beat(viewer, s)
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")
    ended = await one("SELECT end_reason FROM playback_sessions WHERE id = :s", s=s["session_id"])
    assert ended[0] == "refused"


async def test_an_episode_resumes_where_it_stopped(stack: Stack, editor: Browser) -> None:
    eps = await episodes()
    first, second = eps[0][0], eps[1][0]
    await publish_episode(editor, first)
    await publish_episode(editor, second)
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await viewer.put(
        f"{API}/me/progress",
        json={
            "title_id": KANO,
            "slug": "kano-to-cairo",
            "kind": "series",
            "episode": {"id": second, "season": eps[1][1], "number": eps[1][2], "title": "x"},
            "next_episode": None,
            "position_sec": 30,
            "duration_sec": 61,
            "finished": False,
            "updated_at": "2026-12-27T10:00:00Z",
            "episodes": {
                first: {"position_sec": 61, "duration_sec": 61, "finished": True},
                second: {"position_sec": 30, "duration_sec": 61, "finished": False},
            },
        },
    )
    assert r.status_code == 200, r.text
    for eid, expected in ((second, 30), (first, None)):
        s = (await start(viewer, KANO, json={"episode_id": eid})).json()
        assert s["resume_position_sec"] == expected
        await viewer.post(
            f"{API}/playback/sessions/{s['session_id']}/end", json={"key": s["session_key"]}
        )


# ---- Circles --------------------------------------------------------------------------------


@pytest.mark.parametrize("state", ["draft", "scheduled"])
async def test_an_episode_circle_opens_with_the_episode(
    stack: Stack, editor: Browser, state: str
) -> None:
    first, second = (await episodes())[0][0], (await episodes())[1][0]
    viewer = await stack.signup("vi@example.com", "Vi")
    r = await viewer.post(
        f"{API}/circles/{KANO}/comments",
        json={"text": "Ọ̀rẹ́ mi!", "movie_time_sec": 10, "episode_id": first},
    )
    assert r.status_code == 201, r.text
    await sql(
        "UPDATE episodes SET status = :s, publish_at = now() + interval '1 day' WHERE id = :e",
        s=state,
        e=second,
    )
    r = await viewer.post(
        f"{API}/circles/{KANO}/comments",
        json={"text": "Too early", "movie_time_sec": 10, "episode_id": second},
    )
    assert (r.status_code, code(r)) == (404, "EPISODE_NOT_FOUND")
    r = await viewer.get(f"{API}/circles/{KANO}", params={"to": 20, "episode_id": second})
    assert r.status_code == 404
