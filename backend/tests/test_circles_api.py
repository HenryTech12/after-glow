"""Movie Circles over HTTP (spec 8.8, D-077): the spoiler-safe window, finishing to open "show
all" and "After the credits", who may write, filters, slow mode and the hourly limit,
duplicates, privacy modes, likes, reports holding a comment, blocks, kids profiles, reactions
feeding the heat bar, and the polling fallback of the realtime channel. An allow test and a
deny test for each rule."""

from typing import Any

import pytest
from redis.asyncio import Redis

from app.core.config import Settings
from app.modules.circles import live
from tests.conftest import TEST_REDIS_URL, Browser, Stack, make_settings, sql
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import staff
from tests.test_playback_api import one

API = "/api/v1"
FILM = "ttl_0f4eju7"  # "All", 88 minutes
MATURE = "ttl_0ohjijs"  # 18+


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        circle_slow_mode_seconds=5,
        circle_comments_per_hour=30,
        circle_report_hold=2,
    )


@pytest.fixture
async def cat(stack: Stack) -> Stack:
    await seed()
    return stack


async def viewer(stack: Stack, email: str, name: str) -> Browser:
    b = await stack.signup(email=email, name=name)
    me = (await b.get(f"{API}/auth/session")).json()
    if me["profile"] is None:
        profiles = (await b.get(f"{API}/profiles")).json()["items"]
        pid = (
            profiles[0]["id"]
            if profiles
            else (await b.post(f"{API}/profiles", json={"name": name})).json()["id"]
        )
        assert (await b.post(f"{API}/profiles/{pid}/select")).status_code == 200
    return b


async def mode(b: Browser, circle_mode: str) -> None:
    current = (await b.get(f"{API}/me/settings")).json()
    current["privacy"]["circle_mode"] = circle_mode
    r = await b.put(f"{API}/me/settings", json=current)
    assert r.status_code == 200, r.text


async def comment(b: Browser, at: float, text: str, **extra: Any) -> Any:
    return await b.post(
        f"{API}/circles/{FILM}/comments", json={"text": text, "movie_time_sec": at, **extra}
    )


async def no_slow_mode() -> None:
    redis = Redis.from_url(TEST_REDIS_URL)
    keys = [k async for k in redis.scan_iter("circle:slow:*")]
    if keys:
        await redis.delete(*keys)
    await redis.aclose()


async def window(b: Browser, to: float, **params: Any) -> Any:
    return await b.get(f"{API}/circles/{FILM}", params={"to": to, **params})


async def finish(b: Browser, title: str = FILM) -> None:
    r = await b.put(
        f"{API}/me/progress",
        json={
            "title_id": title,
            "slug": title,
            "kind": "movie",
            "episode": None,
            "next_episode": None,
            "position_sec": 5200,
            "duration_sec": 5280,
            "finished": True,
            "updated_at": "2026-12-20T10:00:00Z",
            "episodes": {},
        },
    )
    assert r.status_code == 200, r.text


async def forget_cache(stack: Stack) -> None:
    redis = stack.app.state.redis
    keys = [k async for k in redis.scan_iter("cat:*")]
    if keys:
        await redis.delete(*keys)


@pytest.fixture
async def ada(cat: Stack) -> Browser:
    b = await viewer(cat, "ada@example.com", "Ada")
    await mode(b, "public")
    return b


@pytest.fixture
async def bayo(cat: Stack) -> Browser:
    b = await viewer(cat, "bayo@example.com", "Bayo")
    await mode(b, "public")
    return b


# ---- The window ------------------------------------------------------------------------------


async def test_the_window_holds_only_comments_up_to_the_viewers_position(
    cat: Stack, ada: Browser
) -> None:
    for at, text in [(30, "the opening shot"), (200, "that market scene"), (900, "no way")]:
        assert (await comment(ada, at, text)).status_code == 201
        await no_slow_mode()
    guest = await cat.browser()
    body = (await window(guest, 250)).json()
    assert [c["text"] for c in body["items"]] == ["the opening shot", "that market scene"]
    assert body["hidden_after"] == 1
    assert body["finished"] is False
    assert body["items"][0]["author"]["name"] == "Ada"
    assert body["items"][0]["mine"] is False
    assert set(body["items"][0]) == {
        "id", "title_id", "episode_id", "thread", "movie_time_sec", "author", "visibility",
        "mine", "text", "spoiler", "likes", "liked", "top", "created_at",
    }  # fmt: skip
    assert [r["emoji"] for r in body["reactions"]] == ["🔥", "😂", "😭", "😱", "❤️", "👏"]
    # A five-minute window: older comments come with `from`.
    later = (await window(guest, 1000)).json()
    assert [c["text"] for c in later["items"]] == ["no way"]
    early = (await window(guest, 1000, **{"from": 0})).json()
    assert len(early["items"]) == 3


async def test_show_all_and_after_the_credits_open_only_after_finishing(ada: Browser) -> None:
    assert (await comment(ada, 900, "the twist!")).status_code == 201
    await no_slow_mode()
    r = await window(ada, 10, all="true")
    assert r.status_code == 403 and r.json()["error"]["code"] == "CIRCLE_LOCKED"
    r = await window(ada, 10, thread="after_credits")
    assert r.status_code == 403 and r.json()["error"]["code"] == "CIRCLE_LOCKED"
    # "I've finished": the viewer's own word opens it on this view.
    said = await window(ada, 10, all="true", finished="true")
    assert said.status_code == 200 and said.json()["finished"] is True
    await finish(ada)
    body = (await window(ada, 10, all="true")).json()
    assert [c["text"] for c in body["items"]] == ["the twist!"] and body["hidden_after"] == 0
    assert body["finished"] is True
    await no_slow_mode()
    assert (await comment(ada, 0, "what an ending", thread="after_credits")).status_code == 201
    credits = (await window(ada, 10, thread="after_credits")).json()
    assert [c["text"] for c in credits["items"]] == ["what an ending"]


async def test_privacy_modes(cat: Stack, ada: Browser, bayo: Browser) -> None:
    await mode(ada, "private")
    mine = await comment(ada, 60, "a note for me")
    assert mine.status_code == 201 and mine.json()["visibility"] == "private"
    assert mine.json()["mine"] is True
    await mode(bayo, "anonymous")
    anon = await comment(bayo, 70, "who sent this")
    assert anon.json()["author"] is None
    guest = await cat.browser()
    seen = [c["text"] for c in (await window(guest, 100)).json()["items"]]
    assert seen == ["who sent this"]
    own = [c["text"] for c in (await window(ada, 100)).json()["items"]]
    assert own == ["a note for me", "who sent this"]


async def test_a_title_the_viewer_may_not_see_has_no_circle(cat: Stack) -> None:
    guest = await cat.browser()
    assert (await guest.get(f"{API}/circles/ttl_nothere", params={"to": 1})).status_code == 404
    assert (await guest.get(f"{API}/circles/{MATURE}", params={"to": 1})).status_code == 200
    b = await cat.signup(email="mum@example.com", name="Mum")
    kid = (await b.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    await b.post(f"{API}/profiles/{kid['id']}/select")
    await b.patch(f"{API}/profiles/{kid['id']}", json={"circles": True})
    r = await b.get(f"{API}/circles/{MATURE}", params={"to": 1})
    assert r.status_code == 403 and r.json()["error"]["code"] == "TITLE_AGE_RESTRICTED"


# ---- Writing ---------------------------------------------------------------------------------


async def test_guests_and_unverified_accounts_cannot_write(cat: Stack) -> None:
    guest = await cat.browser()
    r = await guest.post(
        f"{API}/circles/{FILM}/comments", json={"text": "hi", "movie_time_sec": 10}
    )
    assert r.status_code in (401, 403)
    b = await viewer(cat, "kemi@example.com", "Kemi")
    await sql("UPDATE users SET email_verified_at = NULL WHERE email = 'kemi@example.com'")
    r = await comment(b, 10, "hi")
    assert r.status_code == 403 and r.json()["error"]["code"] == "EMAIL_NOT_VERIFIED"


async def test_filters_refuse_links_spam_and_blocked_words(ada: Browser) -> None:
    for text, code in [
        ("watch free at bit.ly/xyz", "COMMENT_FILTERED"),
        ("soooooooooooooo good", "COMMENT_FILTERED"),
        ("you are a f*ck1ng idiot", "COMMENT_FILTERED"),
        ("@a @b @c @d look", "COMMENT_FILTERED"),
    ]:
        r = await comment(ada, 10, text)
        assert r.status_code == 422 and r.json()["error"]["code"] == code, text
    assert (await comment(ada, 10, "So good, the score is perfect")).status_code == 201


async def test_slow_mode_duplicates_and_the_hourly_limit(cat: Stack, ada: Browser) -> None:
    assert (await comment(ada, 10, "first")).status_code == 201
    r = await comment(ada, 11, "second")
    assert r.status_code == 429 and r.json()["error"]["code"] == "SLOW_MODE"
    await no_slow_mode()
    r = await comment(ada, 12, "First!")
    assert r.status_code == 422 and r.json()["error"]["code"] == "COMMENT_DUPLICATE"
    words = [
        "amber",
        "birch",
        "cedar",
        "delta",
        "ember",
        "fable",
        "grove",
        "harbor",
        "ivory",
        "jasper",
        "kettle",
        "lumen",
    ]
    for i in range(29):
        await no_slow_mode()
        text = f"{words[i % 12]} {words[(i // 12) % 12]} {words[(i * 5) % 12]} take"
        assert (await comment(ada, 20 + i, text)).status_code == 201, text
    await no_slow_mode()
    r = await comment(ada, 60, "one too many")
    assert r.status_code == 429 and r.json()["error"]["code"] == "RATE_LIMITED"


async def test_a_banned_account_cannot_post(ada: Browser) -> None:
    await sql(
        "INSERT INTO circle_bans (user_id, until, reason) SELECT id, now() + interval '1 day',"
        " 'abuse' FROM users WHERE email = 'ada@example.com'"
    )
    r = await comment(ada, 10, "hello")
    assert r.status_code == 403 and r.json()["error"]["code"] == "CIRCLE_BANNED"
    await sql("UPDATE circle_bans SET until = now() - interval '1 minute'")
    assert (await comment(ada, 10, "hello")).status_code == 201


async def test_likes_count_once_and_mark_top_comments(ada: Browser, bayo: Browser) -> None:
    ids = []
    for at, text in [(100, "one"), (102, "two"), (104, "three")]:
        ids.append((await comment(ada, at, text)).json()["id"])
        await no_slow_mode()
    for _ in range(2):
        r = await bayo.put(f"{API}/circles/comments/{ids[1]}/like")
        assert r.json() == {"likes": 1, "liked": True}
    items = (await window(bayo, 110)).json()["items"]
    assert [c["top"] for c in items] == [False, True, False]
    assert items[1]["liked"] is True
    r = await bayo.delete(f"{API}/circles/comments/{ids[1]}/like")
    assert r.json() == {"likes": 0, "liked": False}


async def test_only_the_author_deletes_a_comment(ada: Browser, bayo: Browser) -> None:
    cid = (await comment(ada, 10, "mine")).json()["id"]
    assert (await bayo.delete(f"{API}/circles/comments/{cid}")).status_code == 404
    assert (await ada.delete(f"{API}/circles/comments/{cid}")).status_code == 204
    assert (await window(ada, 20)).json()["items"] == []


# ---- Reports and blocks ----------------------------------------------------------------------


async def test_enough_reports_hold_a_comment_for_review(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    cid = (await comment(ada, 10, "a hot take")).json()["id"]
    kemi = await viewer(cat, "kemi@example.com", "Kemi")
    body = {"reason": "abuse"}
    assert (await ada.post(f"{API}/circles/comments/{cid}/report", json=body)).status_code == 422
    for _ in range(2):  # the same person twice counts once
        assert (
            await bayo.post(f"{API}/circles/comments/{cid}/report", json=body)
        ).status_code == 204
    assert len((await window(kemi, 20)).json()["items"]) == 1
    assert (await kemi.post(f"{API}/circles/comments/{cid}/report", json=body)).status_code == 204
    assert (await window(kemi, 20)).json()["items"] == []
    # The author still sees it while it waits.
    assert [c["text"] for c in (await window(ada, 20)).json()["items"]] == ["a hot take"]


async def test_blocking_hides_someone_and_unblocking_brings_them_back(
    ada: Browser, bayo: Browser
) -> None:
    await mode(ada, "anonymous")
    cid = (await comment(ada, 10, "anonymous words")).json()["id"]
    r = await bayo.post(f"{API}/circles/comments/{cid}/block-author")
    assert r.status_code == 200 and r.json()["name"] == "Anonymous viewer"
    assert (await window(bayo, 20)).json()["items"] == []
    blocks = (await bayo.get(f"{API}/me/blocks")).json()["items"]
    assert [b["name"] for b in blocks] == ["Anonymous viewer"]
    # The block id says nothing that matches an author id on any comment.
    assert blocks[0]["id"].startswith("b_")
    assert (await ada.post(f"{API}/circles/comments/{cid}/block-author")).status_code == 422
    assert (await bayo.delete(f"{API}/me/blocks/{blocks[0]['id']}")).status_code == 204
    assert len((await window(bayo, 20)).json()["items"]) == 1
    assert (await bayo.delete(f"{API}/me/blocks/{blocks[0]['id']}")).status_code == 404


# ---- Kids profiles ---------------------------------------------------------------------------


async def test_kids_profiles_have_circles_off_until_turned_on(cat: Stack) -> None:
    b = await cat.signup(email="mum@example.com", name="Mum")
    kid = (await b.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    assert kid["circles"] is False
    await b.post(f"{API}/profiles/{kid['id']}/select")
    r = await window(b, 10)
    assert r.status_code == 403 and r.json()["error"]["code"] == "CIRCLES_OFF"
    r = await b.patch(f"{API}/profiles/{kid['id']}", json={"circles": True})
    assert r.json()["circles"] is True
    assert (await window(b, 10)).status_code == 200
    # Making a profile a kids one again goes back to the kids default.
    r = await b.patch(f"{API}/profiles/{kid['id']}", json={"kids": False})
    assert r.json()["circles"] is True
    r = await b.patch(f"{API}/profiles/{kid['id']}", json={"kids": True})
    assert r.json()["circles"] is False


# ---- Reactions, heat and the polling fallback -----------------------------------------------


async def test_reactions_feed_the_totals_and_the_heat_bar(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    r = await ada.post(
        f"{API}/circles/{FILM}/reactions",
        json={"counts": {"😱": 12, "🍕": 5}, "at_sec": 3000},
    )
    assert r.status_code == 204
    await bayo.post(f"{API}/circles/{FILM}/reactions", json={"counts": {"😂": 9}, "at_sec": 600})
    totals = {x["emoji"]: x["count"] for x in (await window(ada, 10)).json()["reactions"]}
    assert totals["😱"] == 12 and totals["😂"] == 9 and sum(totals.values()) == 21
    await forget_cache(cat)
    detail = (await ada.get(f"{API}/titles/{FILM}")).json()
    assert len(detail["reaction_heat"]) == 48 and max(detail["reaction_heat"]) == 1.0
    assert [p["kind"] for p in detail["reaction_peaks"]] == ["laugh", "gasp"]
    guest = await cat.browser()
    r = await guest.post(f"{API}/circles/{FILM}/reactions", json={"counts": {"😂": 1}})
    assert r.status_code in (401, 403)


async def test_the_heat_bar_stays_empty_below_twenty_reactions(cat: Stack, ada: Browser) -> None:
    await ada.post(f"{API}/circles/{FILM}/reactions", json={"counts": {"😭": 19}, "at_sec": 60})
    detail = (await ada.get(f"{API}/titles/{FILM}")).json()
    assert detail["reaction_heat"] == [] and detail["reaction_peaks"] == []


async def test_polling_returns_missed_events_filtered_for_the_viewer(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    start = (await window(bayo, 100)).json()["last_event_id"]
    await comment(ada, 50, "near")
    await no_slow_mode()
    await comment(ada, 3000, "far ahead")
    r = await bayo.get(f"{API}/circles/{FILM}/events", params={"since": start, "at": 60})
    body = r.json()
    texts = [e["event"]["comment"]["text"] for e in body["events"]]
    assert texts == ["near"] and body["gap"] is False
    assert "user" not in body["events"][0]["event"]
    again = await bayo.get(
        f"{API}/circles/{FILM}/events", params={"since": body["last_event_id"], "at": 60}
    )
    assert again.json()["events"] == []


async def test_watching_now_counts_live_playback_sessions(cat: Stack) -> None:
    redis = cat.app.state.redis
    await live.mark_watching(redis, FILM, "ps_one", 180)
    await live.mark_watching(redis, FILM, "ps_two", 180)
    guest = await cat.browser()
    assert (await window(guest, 10)).json()["viewers"] == 2
    await live.stop_watching(redis, FILM, "ps_one")
    assert (await window(guest, 10)).json()["viewers"] == 1


async def test_moments_on_home_come_from_reactions_happening_now(cat: Stack, ada: Browser) -> None:
    await ada.post(f"{API}/circles/{FILM}/reactions", json={"counts": {"🔥": 8}, "at_sec": 1234})
    await ada.post(f"{API}/circles/{MATURE}/reactions", json={"counts": {"🔥": 20}, "at_sec": 50})
    await forget_cache(cat)
    home = (await ada.get(f"{API}/home")).json()
    moments = {m["title"]["id"]: m for m in home["moments"]}
    assert moments[FILM]["at_sec"] == 1230
    kid = await cat.signup(email="mum@example.com", name="Mum")
    p = (await kid.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    await kid.post(f"{API}/profiles/{p['id']}/select")
    await forget_cache(cat)
    kids_home = (await kid.get(f"{API}/home")).json()
    assert MATURE not in {m["title"]["id"] for m in kids_home["moments"]}


# ---- Studio moderation -----------------------------------------------------------------------


async def test_moderation_needs_the_moderator_role(cat: Stack, ada: Browser) -> None:
    r = await ada.get(f"{API}/studio/moderation/comments")
    assert r.status_code == 403 and r.json()["error"]["code"] == "STUDIO_FORBIDDEN"
    editor = await staff(cat, "ed@example.com", "editor")
    assert (await editor.get(f"{API}/studio/moderation/comments")).status_code == 403


async def test_moderators_review_reports_hide_restore_and_ban(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    mod = await staff(cat, "mod@example.com", "moderator")
    cid = (await comment(ada, 10, "a rude take")).json()["id"]
    r = await bayo.post(
        f"{API}/circles/comments/{cid}/report", json={"reason": "abuse", "note": "insulting"}
    )
    assert r.status_code == 204
    queue = (await mod.get(f"{API}/studio/moderation/comments")).json()["items"]
    assert [q["id"] for q in queue] == [cid]
    assert queue[0]["reports"] == [{"reason": "abuse", "count": 1}]
    assert queue[0]["notes"] == ["insulting"] and queue[0]["author_name"] == "Ada"
    assert "email" not in str(queue[0])
    # Hide: gone from every circle, the author's own view included.
    r = await mod.post(f"{API}/studio/moderation/comments/{cid}", json={"action": "hide"})
    assert r.status_code == 200 and r.json()["status"] == "hidden"
    assert (await window(ada, 20)).json()["items"] == []
    assert (await mod.get(f"{API}/studio/moderation/comments")).json()["items"] == []
    hidden = (await mod.get(f"{API}/studio/moderation/comments", params={"state": "hidden"})).json()
    assert [h["id"] for h in hidden["items"]] == [cid]
    r = await mod.post(f"{API}/studio/moderation/comments/{cid}", json={"action": "restore"})
    assert r.json()["status"] == "visible"
    assert len((await window(bayo, 20)).json()["items"]) == 1
    # Ban the author for a day: they cannot post until it ends or is lifted.
    r = await mod.post(
        f"{API}/studio/moderation/bans", json={"comment_id": cid, "days": 1, "reason": "abuse"}
    )
    assert r.status_code == 201 and r.json()["name"] == "Ada"
    await no_slow_mode()
    assert (await comment(ada, 30, "let me in")).json()["error"]["code"] == "CIRCLE_BANNED"
    bans = (await mod.get(f"{API}/studio/moderation/bans")).json()["items"]
    assert (await mod.delete(f"{API}/studio/moderation/bans/{bans[0]['id']}")).status_code == 204
    assert (await comment(ada, 30, "let me in")).status_code == 201
    actions = await one(
        "SELECT array_agg(action ORDER BY created_at) FROM audit_logs WHERE action LIKE 'circle.%'"
    )
    assert actions[0] == [
        "circle.comment.hide",
        "circle.comment.restore",
        "circle.ban",
        "circle.unban",
    ]


async def test_the_account_export_holds_comments_and_blocks(ada: Browser, bayo: Browser) -> None:
    cid = (await comment(ada, 10, "exported words")).json()["id"]
    await bayo.post(f"{API}/circles/comments/{cid}/block-author")
    mine = (await ada.get(f"{API}/me/export")).json()["circles"]
    assert [c["text"] for c in mine["comments"]] == ["exported words"]
    theirs = (await bayo.get(f"{API}/me/export")).json()["circles"]
    assert [b["name"] for b in theirs["blocked"]] == ["Ada"]
