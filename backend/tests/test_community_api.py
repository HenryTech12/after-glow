"""Community over HTTP (spec 8.10, Increment 11, D-135 to D-140): groups (public and private,
invite links, roles, leaving, removing), posts (messages, movie cards, polls, debates with
replies split by side), the shared watchlist, follows, blocks and mutes, ratings and reviews,
reports and the Studio queue, the group channel's events, and follows reaching party invites.
An allow test and a deny test for each rule."""

from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.modules.community import service as community
from app.modules.parties import service as parties
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, Browser, Stack, make_settings, sql
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import staff
from tests.test_circles_api import FILM, MATURE, viewer

API = "/api/v1"


@pytest.fixture
def settings() -> Settings:
    return make_settings(country_header="cf-ipcountry")


@pytest.fixture
async def cat(stack: Stack) -> Stack:
    await seed()
    return stack


@pytest.fixture
async def ada(cat: Stack) -> Browser:
    return await viewer(cat, "ada@example.com", "Ada")


@pytest.fixture
async def bayo(cat: Stack) -> Browser:
    return await viewer(cat, "bayo@example.com", "Bayo")


@pytest.fixture
async def chi(cat: Stack) -> Browser:
    return await viewer(cat, "chi@example.com", "Chi")


async def calm() -> None:
    """Slow mode is per person; tests post faster than people do."""
    redis = Redis.from_url(TEST_REDIS_URL)
    keys = [k async for k in redis.scan_iter("community:slow:*")]
    if keys:
        await redis.delete(*keys)
    await redis.aclose()


async def make_group(b: Browser, **body: Any) -> dict[str, Any]:
    r = await b.post(f"{API}/groups", json={"name": "Nolly Nights", **body})
    assert r.status_code == 201, r.text
    return dict(r.json())


def token_of(group: dict[str, Any]) -> str:
    return str(group["invite_path"]).rsplit(".", 1)[1]


async def joined(owner: Browser, *others: Browser, **body: Any) -> dict[str, Any]:
    g = await make_group(owner, **body)
    for b in others:
        r = await b.post(f"{API}/groups/{g['id']}/join", json={"token": token_of(g)})
        assert r.status_code == 200, r.text
    return g


async def post(b: Browser, group_id: str, **body: Any) -> Any:
    await calm()
    return await b.post(f"{API}/groups/{group_id}/posts", json={"kind": "message", **body})


async def person_of(b: Browser, other: Browser, name: str) -> str:
    """The id `b` knows `other` by: read from a shared group's member list."""
    del other
    groups = (await b.get(f"{API}/groups", params={"scope": "mine"})).json()["items"]
    for g in groups:
        for m in (await b.get(f"{API}/groups/{g['id']}/members")).json()["items"]:
            if m["name"] == name:
                return str(m["id"])
    raise AssertionError(f"{name} is not in any of this person's groups")


# ---- Who can use it ----------------------------------------------------------------------


async def test_guests_may_only_discover_and_read_public_groups(cat: Stack, ada: Browser) -> None:
    public = await make_group(ada, visibility="public")
    private = await make_group(ada, name="Just us")
    guest = await cat.browser()
    found = (await guest.get(f"{API}/groups", params={"scope": "discover"})).json()["items"]
    assert [g["id"] for g in found] == [public["id"]]
    assert found[0]["invite_path"] is None and found[0]["role"] is None
    assert (await guest.get(f"{API}/groups/{public['id']}")).status_code == 200
    r = await guest.get(f"{API}/groups/{private['id']}")
    assert r.status_code == 404 and r.json()["error"]["code"] == "GROUP_NOT_FOUND"
    assert (await guest.get(f"{API}/groups", params={"scope": "mine"})).status_code == 401
    for method, url in [
        ("POST", "/groups"),
        ("POST", f"/groups/{public['id']}/join"),
        ("GET", f"/groups/{public['id']}/posts"),
        ("GET", "/people"),
        ("GET", "/me/safety"),
        ("POST", "/reports"),
        ("PUT", f"/titles/{FILM}/rating"),
    ]:
        r = await guest.request(method, f"{API}{url}", json={})
        assert r.status_code in (401, 409), (url, r.text)


async def test_kids_profiles_have_no_community(ada: Browser) -> None:
    kid = (await ada.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    await ada.post(f"{API}/profiles/{kid['id']}/select")
    r = await ada.post(f"{API}/groups", json={"name": "Cartoon club"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "COMMUNITY_KIDS"
    assert (await ada.get(f"{API}/people")).status_code == 403


async def test_writing_needs_a_confirmed_email_and_no_posting_pause(
    ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    assert (await post(bayo, g["id"], text="Hello all")).status_code == 201
    await sql("UPDATE users SET email_verified_at = NULL WHERE email = 'bayo@example.com'")
    r = await post(bayo, g["id"], text="Still here?")
    assert r.status_code == 403 and r.json()["error"]["code"] == "EMAIL_NOT_VERIFIED"
    await sql("UPDATE users SET email_verified_at = now() WHERE email = 'bayo@example.com'")
    await sql(
        "INSERT INTO circle_bans (user_id, until, reason) SELECT id, now() + interval '1 day',"
        " 'abuse' FROM users WHERE email = 'bayo@example.com'"
    )
    r = await post(bayo, g["id"], text="Let me back")
    assert r.status_code == 403 and r.json()["error"]["code"] == "COMMUNITY_PAUSED"
    assert "until" in r.json()["error"]["details"]


# ---- Groups ------------------------------------------------------------------------------


async def test_a_private_group_is_joined_only_with_its_invite_link(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await make_group(ada)
    assert g["role"] == "owner" and g["visibility"] == "private"
    assert g["invite_path"].startswith(f"/groups/join/{g['id']}.")
    r = await bayo.get(f"{API}/groups/{g['id']}")
    assert r.status_code == 404 and r.json()["error"]["code"] == "GROUP_NOT_FOUND"
    r = await bayo.post(f"{API}/groups/{g['id']}/join", json={"token": "wrong-token"})
    assert r.status_code == 404 and r.json()["error"]["code"] == "GROUP_INVITE_INVALID"
    r = await bayo.post(f"{API}/groups/{g['id']}/join", json={})
    assert r.status_code == 404
    r = await bayo.post(f"{API}/groups/{g['id']}/join", json={"token": token_of(g)})
    assert r.status_code == 200 and r.json()["role"] == "member"
    assert r.json()["invite_path"] is None
    assert r.json()["members_count"] == 2
    # A new link stops the old one working.
    fresh = (await ada.post(f"{API}/groups/{g['id']}/invite")).json()
    assert token_of(fresh) != token_of(g)
    r = await chi.post(f"{API}/groups/{g['id']}/join", json={"token": token_of(g)})
    assert r.json()["error"]["code"] == "GROUP_INVITE_INVALID"
    assert (
        await chi.post(f"{API}/groups/{g['id']}/join", json={"token": token_of(fresh)})
    ).status_code == 200


async def test_public_groups_are_joined_without_a_link(ada: Browser, bayo: Browser) -> None:
    g = await make_group(ada, visibility="public")
    mine = (await bayo.get(f"{API}/groups", params={"scope": "discover"})).json()["items"]
    assert [x["id"] for x in mine] == [g["id"]]
    assert (await bayo.post(f"{API}/groups/{g['id']}/join", json={})).status_code == 200
    assert (await bayo.get(f"{API}/groups", params={"scope": "discover"})).json()["items"] == []
    mine = (await bayo.get(f"{API}/groups", params={"scope": "mine"})).json()["items"]
    assert [x["id"] for x in mine] == [g["id"]]


async def test_only_owners_and_admins_see_and_replace_the_invite_link(
    ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    r = await bayo.post(f"{API}/groups/{g['id']}/invite")
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_ADMIN_ONLY"
    bid = await person_of(ada, bayo, "Bayo")
    r = await ada.put(f"{API}/groups/{g['id']}/members/{bid}/role", json={"role": "admin"})
    assert r.status_code == 200
    again = (await bayo.get(f"{API}/groups/{g['id']}")).json()
    assert again["role"] == "admin" and again["invite_path"]
    assert (await bayo.post(f"{API}/groups/{g['id']}/invite")).status_code == 200


async def test_only_the_owner_changes_roles_and_handing_over_makes_them_admin(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    bid = await person_of(ada, bayo, "Bayo")
    cid = await person_of(ada, chi, "Chi")
    r = await bayo.put(f"{API}/groups/{g['id']}/members/{cid}/role", json={"role": "admin"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_OWNER_ONLY"
    me = await person_of(bayo, ada, "Ada")
    r = await ada.put(f"{API}/groups/{g['id']}/members/{me}/role", json={"role": "member"})
    assert r.status_code == 404 and r.json()["error"]["code"] == "MEMBER_NOT_FOUND"
    r = await ada.put(f"{API}/groups/{g['id']}/members/{bid}/role", json={"role": "owner"})
    roles = {m["name"]: m["role"] for m in r.json()["items"]}
    assert roles == {"Ada": "admin", "Bayo": "owner", "Chi": "member"}


async def test_the_owner_hands_over_before_leaving(ada: Browser, bayo: Browser) -> None:
    g = await joined(ada, bayo)
    r = await ada.post(f"{API}/groups/{g['id']}/leave")
    assert r.status_code == 409 and r.json()["error"]["code"] == "OWNER_CANNOT_LEAVE"
    assert (await bayo.post(f"{API}/groups/{g['id']}/leave")).status_code == 204
    # Left a private group: it is gone for them.
    assert (await bayo.get(f"{API}/groups/{g['id']}")).status_code == 404


async def test_admins_remove_members_but_only_the_owner_removes_admins(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    bid = await person_of(ada, bayo, "Bayo")
    cid = await person_of(ada, chi, "Chi")
    r = await chi.delete(f"{API}/groups/{g['id']}/members/{bid}")
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_ADMIN_ONLY"
    await ada.put(f"{API}/groups/{g['id']}/members/{bid}/role", json={"role": "admin"})
    await ada.put(f"{API}/groups/{g['id']}/members/{cid}/role", json={"role": "admin"})
    r = await bayo.delete(f"{API}/groups/{g['id']}/members/{cid}")
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_OWNER_ONLY"
    owner = await person_of(bayo, ada, "Ada")
    assert (await bayo.delete(f"{API}/groups/{g['id']}/members/{owner}")).status_code == 403
    r = await ada.delete(f"{API}/groups/{g['id']}/members/{cid}")
    assert {m["name"] for m in r.json()["items"]} == {"Ada", "Bayo"}
    assert (await chi.get(f"{API}/groups/{g['id']}")).status_code == 404


async def test_a_group_name_runs_through_the_word_filter(ada: Browser) -> None:
    r = await ada.post(f"{API}/groups", json={"name": "Visit https://spam.example now"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "COMMENT_FILTERED"
    assert "here" in r.json()["error"]["message"]


# ---- Posts -------------------------------------------------------------------------------


async def test_only_members_read_and_post(ada: Browser, bayo: Browser) -> None:
    g = await make_group(ada, visibility="public")
    r = await post(bayo, g["id"], text="Hi")
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_NOT_MEMBER"
    r = await bayo.get(f"{API}/groups/{g['id']}/events")
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_NOT_MEMBER"
    await bayo.post(f"{API}/groups/{g['id']}/join", json={})
    r = await post(bayo, g["id"], text="Hi", spoiler=True)
    assert r.status_code == 201
    body = r.json()
    assert body["mine"] and body["spoiler"] and body["author"]["name"] == "Bayo"
    assert body["author"]["id"].startswith("pu_")
    items = (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["items"]
    assert [(p["text"], p["mine"]) for p in items] == [("Hi", False)]


async def test_slow_mode_and_the_word_filter_apply_to_posts(ada: Browser) -> None:
    g = await make_group(ada)
    assert (await post(ada, g["id"], text="First")).status_code == 201
    r = await ada.post(f"{API}/groups/{g['id']}/posts", json={"kind": "message", "text": "Again"})
    assert r.status_code == 429 and r.json()["error"]["code"] == "SLOW_MODE"
    r = await post(ada, g["id"], text="go to https://example.com")
    assert r.status_code == 422 and r.json()["error"]["code"] == "COMMENT_FILTERED"
    r = await post(ada, g["id"], text="")
    assert r.status_code == 422


async def test_movie_cards_only_for_titles_the_reader_may_watch(
    ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    r = await post(ada, g["id"], kind="title", title_id=FILM)
    assert r.status_code == 201 and r.json()["title"]["id"] == FILM
    r = await post(ada, g["id"], kind="title", title_id="ttl_nothere")
    assert r.status_code == 404 and r.json()["error"]["code"] == "TITLE_NOT_FOUND"
    assert (await post(ada, g["id"], kind="title", title_id=MATURE)).status_code == 201
    # Bayo's profile may only watch up to 12: the 18+ card is left out of his list.
    await sql(
        "UPDATE profiles SET max_age = 12 WHERE user_id ="
        " (SELECT id FROM users WHERE email = 'bayo@example.com')"
    )
    shown = (await bayo.get(f"{API}/groups/{g['id']}/posts")).json()["items"]
    assert [p["title"]["id"] for p in shown] == [FILM]
    r = await post(bayo, g["id"], kind="title", title_id=MATURE)
    assert r.status_code == 404


async def test_polls_count_one_vote_each_and_votes_can_change(ada: Browser, bayo: Browser) -> None:
    g = await joined(ada, bayo)
    r = await post(ada, g["id"], kind="poll", question="Friday?", options=["Okada", "Lagos"])
    assert r.status_code == 201
    poll = r.json()
    assert [o["id"] for o in poll["poll"]["options"]] == ["a", "b"]
    r = await post(ada, g["id"], kind="poll", question="Only one?", options=["Yes"])
    assert r.status_code == 422
    url = f"{API}/groups/{g['id']}/posts/{poll['id']}/vote"
    assert (await bayo.put(url, json={"option": "z"})).status_code == 422
    await bayo.put(url, json={"option": "a"})
    await bayo.put(url, json={"option": "b"})
    r = await ada.put(url, json={"option": "b"})
    out = r.json()["poll"]
    assert out["total"] == 2 and out["my_vote"] == "b"
    assert {o["id"]: o["votes"] for o in out["options"]} == {"a": 0, "b": 2}
    # A vote on something that isn't a poll is refused.
    msg = (await post(ada, g["id"], text="hi")).json()
    assert (
        await bayo.put(f"{API}/groups/{g['id']}/posts/{msg['id']}/vote", json={"option": "a"})
    ).status_code == 404


async def test_debates_split_replies_by_side_and_a_reply_takes_a_side(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    r = await post(ada, g["id"], kind="debate", take="Sequels beat originals")
    assert r.status_code == 201
    d = r.json()
    assert (await post(ada, g["id"], kind="debate", take="No")).status_code == 422
    base = f"{API}/groups/{g['id']}/posts/{d['id']}"
    await calm()
    r = await bayo.post(f"{base}/replies", json={"side": "disagree", "text": "Never in Nollywood"})
    assert r.status_code == 201 and r.json()["side"] == "disagree"
    await chi.put(f"{base}/side", json={"side": "agree"})
    await calm()
    # Chi already took a side: replying on the other one doesn't change it.
    await chi.post(f"{base}/replies", json={"side": "disagree", "text": "Fair point though"})
    out = (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["items"][0]["debate"]
    assert (out["agree"], out["disagree"]) == (1, 1)
    assert out["replies"] == {"agree": 0, "disagree": 2}
    replies = (await ada.get(f"{base}/replies")).json()["items"]
    assert [x["text"] for x in replies] == ["Never in Nollywood", "Fair point though"]


async def test_authors_and_staff_remove_posts_others_cannot(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    p = (await post(bayo, g["id"], text="Mine")).json()
    url = f"{API}/groups/{g['id']}/posts/{p['id']}"
    r = await chi.delete(url)
    assert r.status_code == 403 and r.json()["error"]["code"] == "GROUP_ADMIN_ONLY"
    assert (await bayo.delete(url)).status_code == 204
    q = (await post(bayo, g["id"], text="Again")).json()
    assert (await ada.delete(f"{API}/groups/{g['id']}/posts/{q['id']}")).status_code == 204
    assert (await chi.get(f"{API}/groups/{g['id']}/posts")).json()["items"] == []


async def test_blocked_people_are_hidden_and_muted_people_folded(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    await post(bayo, g["id"], text="From Bayo")
    await post(chi, g["id"], text="From Chi")
    bid = await person_of(ada, bayo, "Bayo")
    cid = await person_of(ada, chi, "Chi")
    assert (await ada.put(f"{API}/people/{bid}/block")).status_code == 200
    r = await ada.put(f"{API}/people/{cid}/mute")
    assert [m["name"] for m in r.json()["muted"]] == ["Chi"]
    items = (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["items"]
    assert [(p["text"], p["folded"]) for p in items] == [("From Chi", True)]
    # Others still see everything.
    assert len((await chi.get(f"{API}/groups/{g['id']}/posts")).json()["items"]) == 2
    await ada.delete(f"{API}/people/{bid}/block")
    await ada.delete(f"{API}/people/{cid}/mute")
    items = (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["items"]
    assert [p["folded"] for p in items] == [False, False]


async def test_the_events_feed_leaves_out_blocked_authors_and_their_ids(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    start = (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["last_event_id"]
    assert start == (await ada.get(f"{API}/groups/{g['id']}/events")).json()["last_event_id"]
    await ada.put(f"{API}/people/{await person_of(ada, bayo, 'Bayo')}/block")
    await ada.put(f"{API}/people/{await person_of(ada, chi, 'Chi')}/mute")
    await post(bayo, g["id"], text="blocked")
    await post(chi, g["id"], text="muted")
    await post(ada, g["id"], kind="poll", question="Tonight?", options=["Yes", "No"])
    r = await ada.get(f"{API}/groups/{g['id']}/events", params={"since": start})
    events = [e["event"] for e in r.json()["events"]]
    assert [e["type"] for e in events] == ["changed", "changed"]
    assert all("user" not in e for e in events)
    seen = (await chi.get(f"{API}/groups/{g['id']}/events", params={"since": start})).json()
    texts = [e["event"]["post"]["text"] for e in seen["events"] if e["event"]["type"] == "post"]
    assert texts == ["blocked", "muted"]
    assert all(
        not e["event"]["post"]["mine"] for e in seen["events"] if e["event"]["type"] == "post"
    )


# ---- Shared watchlist --------------------------------------------------------------------


async def test_members_share_a_watchlist(ada: Browser, bayo: Browser, chi: Browser) -> None:
    g = await joined(ada, bayo)
    r = await bayo.put(f"{API}/groups/{g['id']}/watchlist/{FILM}")
    assert [(w["title"]["id"], w["added_by"]) for w in r.json()["items"]] == [(FILM, "Bayo")]
    r = await chi.put(f"{API}/groups/{g['id']}/watchlist/{FILM}")
    assert r.status_code == 404
    r = await ada.delete(f"{API}/groups/{g['id']}/watchlist/{FILM}")
    assert r.json()["items"] == []


# ---- People ------------------------------------------------------------------------------


async def test_follow_people_you_know_but_not_strangers(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    await joined(ada, bayo)
    people = (await ada.get(f"{API}/people")).json()["items"]
    assert [(p["name"], p["following"]) for p in people] == [("Bayo", False)]
    r = await ada.put(f"{API}/people/{people[0]['id']}/follow")
    assert r.status_code == 200 and r.json()["following"] is True
    # Chi shares nothing with Ada: Ada can't name her.
    assert "Chi" not in [p["name"] for p in (await ada.get(f"{API}/people")).json()["items"]]
    r = await ada.put(f"{API}/people/pu_strangerstranger/follow")
    assert r.status_code == 404 and r.json()["error"]["code"] == "PERSON_NOT_FOUND"
    r = await ada.delete(f"{API}/people/{people[0]['id']}/follow")
    assert r.json()["following"] is False


async def test_a_block_ends_following_both_ways_and_hides_the_blocker(
    ada: Browser, bayo: Browser
) -> None:
    await joined(ada, bayo)
    bid = await person_of(ada, bayo, "Bayo")
    aid = await person_of(bayo, ada, "Ada")
    await ada.put(f"{API}/people/{bid}/follow")
    await bayo.put(f"{API}/people/{aid}/follow")
    await ada.put(f"{API}/people/{bid}/block")
    r = await ada.put(f"{API}/people/{bid}/follow")
    assert r.status_code == 409 and r.json()["error"]["code"] == "PERSON_BLOCKED"
    # Bayo no longer finds Ada, and doesn't follow her any more.
    assert (await bayo.get(f"{API}/people")).json()["items"] == []
    safety = (await ada.get(f"{API}/me/safety")).json()
    assert [p["name"] for p in safety["blocked"]] == ["Bayo"] and safety["muted"] == []


async def test_following_the_host_lets_their_party_invite_arrive(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    current = (await bayo.get(f"{API}/me/settings")).json()
    current["privacy"]["who_can_invite"] = "following"
    current["privacy"]["party_requests"] = True
    await bayo.put(f"{API}/me/settings", json=current)
    await joined(ada, bayo)
    aid = await person_of(bayo, ada, "Ada")
    bid = await person_of(ada, bayo, "Bayo")

    async def invite() -> Any:
        return await ada.post(f"{API}/parties", json={"title_id": FILM, "people": [bid]})

    async def invites() -> list[bool]:
        """Bayo's invites, newest first: True for each that came as a Party request."""
        r = await bayo.get(f"{API}/parties", params={"tab": "invites"})
        return [p["request"] for p in r.json()["items"]]

    # Ada doesn't follow Bayo and they've never watched together: she can't invite him by name.
    r = await invite()
    assert r.status_code == 403 and r.json()["error"]["code"] == "INVITE_NOT_ALLOWED"
    assert bid not in [c["id"] for c in (await ada.get(f"{API}/parties/people")).json()["items"]]
    # Ada follows Bayo: he is on her invite list, but he doesn't follow her, so it's a request.
    await ada.put(f"{API}/people/{bid}/follow")
    assert bid in [c["id"] for c in (await ada.get(f"{API}/parties/people")).json()["items"]]
    assert (await invite()).status_code == 201
    assert await invites() == [True]
    # Bayo follows Ada back: her next invite arrives as an invite.
    await bayo.put(f"{API}/people/{aid}/follow")
    assert (await invite()).status_code == 201
    assert sorted(await invites()) == [False, True]


# ---- Ratings and reviews -----------------------------------------------------------------


async def test_a_review_needs_a_rating_and_is_one_per_profile(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    body = {"body": "A ride from start to finish.", "spoiler": False}
    r = await ada.put(f"{API}/titles/{FILM}/review", json=body)
    assert r.status_code == 422 and r.json()["error"]["code"] == "RATING_REQUIRED"
    r = await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 4})
    assert r.json() == {"rating": 4, "review": None}
    r = await ada.put(f"{API}/titles/{FILM}/review", json=body)
    assert r.json()["review"]["rating"] == 4 and r.json()["review"]["author"] == "Ada"
    await ada.put(f"{API}/titles/{FILM}/review", json={**body, "body": "Even better again."})
    guest = await cat.browser()
    items = (await guest.get(f"{API}/titles/{FILM}/reviews")).json()["items"]
    assert [i["body"] for i in items] == ["Even better again."]
    assert "helpful_count" not in items[0]
    assert (await bayo.get(f"{API}/titles/{FILM}/my-review")).json() == {
        "rating": None,
        "review": None,
    }
    assert (await ada.delete(f"{API}/titles/{FILM}/review")).json()["review"] is None
    assert (await guest.get(f"{API}/titles/{FILM}/reviews")).json()["items"] == []
    r = await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 6})
    assert r.status_code == 422


async def test_ratings_move_the_titles_average_and_count(ada: Browser, bayo: Browser) -> None:
    async def summary() -> tuple[float, int]:
        engine = create_async_engine(TEST_DATABASE_URL)
        async with engine.connect() as conn:
            row = (
                await conn.execute(
                    text("SELECT rating_avg, rating_count FROM titles WHERE id = :s"), {"s": FILM}
                )
            ).one()
        await engine.dispose()
        return float(row[0]), int(row[1])

    await sql("UPDATE titles SET rating_avg = 4.0, rating_count = 3 WHERE id = :s", s=FILM)
    await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 2})
    assert await summary() == pytest.approx((3.5, 4))
    # A change moves the average, not the count; the same rating again moves nothing.
    await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 5})
    assert await summary() == pytest.approx((4.25, 4))
    await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 5})
    assert await summary() == pytest.approx((4.25, 4))
    await bayo.put(f"{API}/titles/{FILM}/rating", json={"rating": 1})
    assert await summary() == pytest.approx((3.6, 5))


async def test_erased_accounts_and_deleted_profiles_leave_the_average(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    from datetime import UTC, datetime

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.modules.users.purge import purge

    async def summary() -> tuple[float, int, int]:
        engine = create_async_engine(TEST_DATABASE_URL)
        async with engine.connect() as conn:
            row = (
                await conn.execute(
                    text(
                        "SELECT rating_avg, rating_count,"
                        " (SELECT count(*) FROM title_ratings WHERE title_id = :s)"
                        " FROM titles WHERE id = :s"
                    ),
                    {"s": FILM},
                )
            ).one()
        await engine.dispose()
        return float(row[0]), int(row[1]), int(row[2])

    await sql("UPDATE titles SET rating_avg = 4.0, rating_count = 3 WHERE id = :s", s=FILM)
    await ada.put(f"{API}/titles/{FILM}/rating", json={"rating": 2})
    await bayo.put(f"{API}/titles/{FILM}/rating", json={"rating": 1})
    # A second profile of Bayo's rates too, then is deleted: its 5 stars go.
    made = await bayo.post(f"{API}/profiles", json={"name": "Kid two"})
    assert made.status_code == 201, made.text
    pid = made.json()["id"]
    await bayo.post(f"{API}/profiles/{pid}/select")
    await bayo.put(f"{API}/titles/{FILM}/rating", json={"rating": 5})
    assert await summary() == pytest.approx((20 / 6, 6, 3))
    assert (await bayo.delete(f"{API}/profiles/{pid}")).status_code == 204
    assert await summary() == pytest.approx((3.0, 5, 2))
    # Ada's account is erased: her 2 stars go; the seeded 3 ratings and Bayo's stay.
    await sql(
        "UPDATE users SET delete_after = now() - interval '1 minute'"
        " WHERE email = 'ada@example.com'"
    )
    engine = create_async_engine(TEST_DATABASE_URL)
    await purge(
        async_sessionmaker(engine, expire_on_commit=False),
        cat.app.state.settings,
        now=datetime.now(UTC),
    )
    await engine.dispose()
    assert await summary() == pytest.approx((13 / 4, 4, 1))


async def test_reviews_only_for_titles_the_viewer_may_watch(ada: Browser) -> None:
    r = await ada.put(f"{API}/titles/ttl_nothere/rating", json={"rating": 3})
    assert r.status_code == 404
    await sql(
        "UPDATE profiles SET max_age = 12 WHERE user_id ="
        " (SELECT id FROM users WHERE email = 'ada@example.com')"
    )
    r = await ada.put(f"{API}/titles/{MATURE}/rating", json={"rating": 3})
    assert r.status_code == 403 and r.json()["error"]["code"] == "TITLE_AGE_RESTRICTED"


async def test_reviews_page_with_a_cursor(cat: Stack, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(community, "REVIEWS_PAGE", 2)
    for i in range(3):
        b = await viewer(cat, f"r{i}@example.com", f"R{i}")
        await b.put(f"{API}/titles/{FILM}/rating", json={"rating": 3})
        await b.put(f"{API}/titles/{FILM}/review", json={"body": f"Review number {i}"})
    guest = await cat.browser()
    first = (await guest.get(f"{API}/titles/{FILM}/reviews")).json()
    assert [i["author"] for i in first["items"]] == ["R2", "R1"] and first["next_cursor"]
    rest = (
        await guest.get(f"{API}/titles/{FILM}/reviews", params={"cursor": first["next_cursor"]})
    ).json()
    assert [i["author"] for i in rest["items"]] == ["R0"] and rest["next_cursor"] is None
    r = await guest.get(f"{API}/titles/{FILM}/reviews", params={"cursor": "nonsense"})
    assert r.status_code == 400


# ---- Reports and the Studio queue --------------------------------------------------------


async def test_reports_reach_moderators_who_remove_or_dismiss(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    p = (await post(bayo, g["id"], text="You are all wrong")).json()
    r = await ada.post(
        f"{API}/reports",
        json={"target": {"kind": "post", "id": p["id"]}, "reason": "harassment"},
    )
    assert r.status_code == 201
    again = await ada.post(
        f"{API}/reports",
        json={"target": {"kind": "post", "id": p["id"]}, "reason": "harassment"},
    )
    assert again.json()["id"] == r.json()["id"]
    r = await bayo.post(
        f"{API}/reports", json={"target": {"kind": "post", "id": p["id"]}, "reason": "spam"}
    )
    assert r.status_code == 422
    assert (await ada.get(f"{API}/studio/moderation")).status_code == 403
    mod = await staff(cat, "mod@example.com", "moderator")
    queue = (await mod.get(f"{API}/studio/moderation")).json()["items"]
    assert [(q["target"]["id"], q["excerpt"], q["status"]) for q in queue] == [
        (p["id"], "You are all wrong", "open")
    ]
    assert "user_id" not in queue[0] and "reporter" not in queue[0]
    r = await mod.post(f"{API}/studio/moderation/{queue[0]['id']}", json={"action": "remove"})
    assert r.json()["status"] == "removed"
    assert (await ada.get(f"{API}/groups/{g['id']}/posts")).json()["items"] == []
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        actions = set(
            (
                await conn.execute(
                    text("SELECT action FROM audit_logs WHERE target_id = :t"), {"t": p["id"]}
                )
            ).scalars()
        )
    await engine.dispose()
    assert actions == {"community.report.remove"}


async def test_you_cannot_report_what_you_cannot_see(ada: Browser, bayo: Browser) -> None:
    g = await make_group(ada)
    p = (await post(ada, g["id"], text="Members only")).json()
    r = await bayo.post(
        f"{API}/reports", json={"target": {"kind": "post", "id": p["id"]}, "reason": "spam"}
    )
    assert r.status_code == 404 and r.json()["error"]["code"] == "REPORT_TARGET_NOT_FOUND"


async def test_a_reported_person_cannot_be_removed_only_dismissed(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    await joined(ada, bayo)
    bid = await person_of(ada, bayo, "Bayo")
    rid = (
        await ada.post(
            f"{API}/reports", json={"target": {"kind": "person", "id": bid}, "reason": "spam"}
        )
    ).json()["id"]
    mod = await staff(cat, "mod@example.com", "moderator")
    r = await mod.post(f"{API}/studio/moderation/{rid}", json={"action": "remove"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "REPORT_ACTION_INVALID"
    r = await mod.post(f"{API}/studio/moderation/{rid}", json={"action": "dismiss"})
    assert r.json()["status"] == "dismissed"


async def test_a_group_party_invites_every_other_member(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Bayo only takes invites from people he follows: sharing the group is enough here.
    current = (await bayo.get(f"{API}/me/settings")).json()
    current["privacy"]["who_can_invite"] = "following"
    current["privacy"]["party_requests"] = False
    await bayo.put(f"{API}/me/settings", json=current)
    g = await joined(ada, bayo, chi)
    # Chi blocked Ada: Chi's invite is stored (Ada sees the same list) but never reaches her.
    await chi.put(f"{API}/people/{await person_of(chi, ada, 'Ada')}/block")
    r = await ada.post(f"{API}/parties", json={"title_id": FILM, "group_id": g["id"]})
    assert r.status_code == 201, r.text
    party = r.json()
    assert sorted(i["name"] for i in party["invited"]) == ["Bayo", "Chi"]
    mine = (await bayo.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    assert [(p["id"], p["request"]) for p in mine] == [(party["id"], False)]
    assert (await chi.get(f"{API}/parties", params={"tab": "invites"})).json()["items"] == []

    # Not a member: the group isn't hers to invite.
    outsider = await viewer(cat, "dee@example.com", "Dee")
    r = await outsider.post(f"{API}/parties", json={"title_id": FILM, "group_id": g["id"]})
    assert r.status_code == 404 and r.json()["error"]["code"] == "GROUP_NOT_FOUND"
    # Too many to invite: refused, not cut short.
    monkeypatch.setattr(parties, "MAX_INVITEES", 1)
    r = await ada.post(f"{API}/parties", json={"title_id": FILM, "group_id": g["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "GROUP_TOO_LARGE_FOR_PARTY"


async def test_an_erased_owner_hands_their_groups_over(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    from datetime import UTC, datetime

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.modules.users.purge import purge

    shared = await joined(ada, bayo, chi, name="Shared")
    alone = await make_group(ada, name="Alone")
    cid = await person_of(ada, chi, "Chi")
    await ada.put(f"{API}/groups/{shared['id']}/members/{cid}/role", json={"role": "admin"})
    await sql(
        "UPDATE users SET delete_after = now() - interval '1 minute'"
        " WHERE email = 'ada@example.com'"
    )
    engine = create_async_engine(TEST_DATABASE_URL)
    counts = await purge(
        async_sessionmaker(engine, expire_on_commit=False),
        cat.app.state.settings,
        now=datetime.now(UTC),
    )
    await engine.dispose()
    assert counts["accounts"] == 1
    # Chi, the admin, now owns the shared group (Bayo joined first, but isn't an admin).
    members = (await chi.get(f"{API}/groups/{shared['id']}/members")).json()["items"]
    assert {m["name"]: m["role"] for m in members} == {"Bayo": "member", "Chi": "owner"}
    # A group with nobody left is gone.
    assert (await chi.get(f"{API}/groups/{alone['id']}")).status_code == 404


# ---- Grouped notices (D-146) -------------------------------------------------------------


async def group_notices(b: Browser) -> list[dict[str, Any]]:
    items = (await b.get(f"{API}/notifications")).json()["items"]
    return [n for n in items if n["kind"] == "group_posts"]


async def unread(b: Browser) -> int:
    return int((await b.get(f"{API}/notifications/unread")).json()["unread"])


async def test_posts_in_a_group_become_one_counted_notice(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi, name="Lagos Movie Club")
    for n in range(5):
        assert (await post(ada, g["id"], text=f"Post {n}")).status_code == 201
    [notice] = await group_notices(bayo)
    assert notice["title"] == "5 new posts in Lagos Movie Club" and notice["count"] == 5
    assert notice["href"] == f"/groups/{g['id']}" and not notice["read"]
    assert notice["body"].startswith("Ada: Post 4")
    assert await unread(bayo) == 1
    assert await group_notices(ada) == []  # never about your own posts
    # Opening the group reads it; the next post starts the count again.
    await bayo.get(f"{API}/groups/{g['id']}/posts")
    assert await unread(bayo) == 0
    await post(ada, g["id"], text="One more")
    [notice] = await group_notices(bayo)
    assert notice["title"] == "1 new post in Lagos Movie Club" and not notice["read"]


async def test_spoilers_stay_hidden_and_mutes_and_blocks_are_respected(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    g = await joined(ada, bayo, chi)
    await post(ada, g["id"], text="He dies at the end", spoiler=True)
    [notice] = await group_notices(bayo)
    assert "dies" not in notice["body"] and "Spoiler" in notice["body"]
    aid = await person_of(chi, ada, "Ada")
    await chi.put(f"{API}/people/{aid}/mute")
    await post(ada, g["id"], text="Again")
    assert [n["count"] for n in await group_notices(chi)] == [1]
    await bayo.put(f"{API}/people/{await person_of(bayo, ada, 'Ada')}/block")
    before = (await group_notices(bayo))[0]["count"]
    await post(ada, g["id"], text="And again")
    assert (await group_notices(bayo))[0]["count"] == before


async def test_turning_group_notices_off_and_mark_all_read(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    g = await joined(ada, bayo)
    await bayo.put(
        f"{API}/me/settings",
        json={"notifications": {"groups": {"in_app": False, "push": False, "email": False}}},
    )
    await post(ada, g["id"], text="Hello")
    assert await group_notices(bayo) == []
    await bayo.put(f"{API}/me/settings", json={})
    await post(ada, g["id"], text="Hello again")
    assert await unread(bayo) == 1
    r = await bayo.post(f"{API}/notifications/read", json={})
    assert r.status_code == 204 and await unread(bayo) == 0
    listed = (await bayo.get(f"{API}/notifications")).json()
    assert listed["unread"] == 0 and all(n["read"] for n in listed["items"])
