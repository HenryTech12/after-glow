"""Watch parties over HTTP (spec 8.9, D-080, D-081): who can see, start, join and run a party;
codes (format, lockout, regenerate, one answer for every bad code); invites (by email, by
past party-mates, the household; privacy settings and blocks); kids rules; host controls;
host transfer and the party ending when everyone leaves; synced playback; chat with the
circle filters, slow mode, mute, reports and blocks; the call layer's tokens, camera slots
and host mute; notifications and the beat tick. An allow test and a deny test for each rule.
"""

import re
import time
from datetime import timedelta
from typing import Any

import pytest
from redis.asyncio import Redis

from app.core.config import Settings
from app.integrations.rtc import Grant, read_jwt, sources
from app.modules.parties import call, presence
from app.modules.parties import service as parties
from tests.conftest import TEST_REDIS_URL, Browser, Stack, make_settings, sql
from tests.test_catalogue_api import seed
from tests.test_circles_api import FILM, MATURE, viewer

API = "/api/v1"
CODE = re.compile(r"^GLOW-[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{4}$")


class FakeSFU:
    """Stands in for LiveKit: records what the API asks of it."""

    url = "ws://sfu.test"

    def __init__(self) -> None:
        self.calls: list[tuple[str, ...]] = []

    def token(self, grant: Grant) -> str:
        from app.integrations.rtc import sign_jwt

        return sign_jwt(
            "test-secret",
            {
                "sub": grant.identity,
                "video": {"room": grant.room, "canPublishSources": sources(grant.camera)},
            },
        )

    async def mute(self, room: str, identity: str, kind: str) -> int:
        self.calls.append(("mute", room, identity, kind))
        return 1

    async def mute_all(self, room: str, except_identity: str) -> int:
        self.calls.append(("mute_all", room, except_identity))
        return 2

    async def set_camera(self, room: str, identity: str, allowed: bool) -> None:
        self.calls.append(("camera", room, identity, str(allowed)))

    async def remove(self, room: str, identity: str) -> None:
        self.calls.append(("remove", room, identity))

    async def close(self, room: str) -> None:
        self.calls.append(("close", room))


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        party_max_members=4,
        party_video_slots=1,
        party_code_failures=3,
        party_chat_slow_mode_seconds=2,
        party_report_hold=2,
    )


@pytest.fixture
async def sfu() -> Any:
    fake = FakeSFU()
    call.configure(fake)
    yield fake
    call.configure(None)


@pytest.fixture
async def cat(stack: Stack, sfu: FakeSFU) -> Stack:
    await seed()
    return stack


async def person(stack: Stack, email: str, name: str, invites: str = "everyone") -> Browser:
    b = await viewer(stack, email, name)
    current = (await b.get(f"{API}/me/settings")).json()
    current["privacy"]["who_can_invite"] = invites
    r = await b.put(f"{API}/me/settings", json=current)
    assert r.status_code == 200, r.text
    return b


async def start(b: Browser, **body: Any) -> dict[str, Any]:
    r = await b.post(f"{API}/parties", json={"title_id": FILM, **body})
    assert r.status_code == 201, r.text
    return dict(r.json())


async def join(b: Browser, code: str, key: str | None = None) -> Any:
    return await b.post(
        f"{API}/parties/join",
        json={"code": code},
        headers={"idempotency-key": key or f"k-{time.monotonic_ns()}"},
    )


async def calm() -> None:
    redis = Redis.from_url(TEST_REDIS_URL)
    keys = [k async for k in redis.scan_iter("party:slow:*")]
    if keys:
        await redis.delete(*keys)
    await redis.aclose()


async def kids_profile(b: Browser) -> None:
    r = await b.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})
    assert r.status_code == 201, r.text
    assert (await b.post(f"{API}/profiles/{r.json()['id']}/select")).status_code == 200


@pytest.fixture
async def ada(cat: Stack) -> Browser:
    return await person(cat, "ada@example.com", "Ada")


@pytest.fixture
async def bayo(cat: Stack) -> Browser:
    return await person(cat, "bayo@example.com", "Bayo")


@pytest.fixture
async def chi(cat: Stack) -> Browser:
    return await person(cat, "chi@example.com", "Chi")


async def live_party(ada: Browser, *guests: Browser) -> dict[str, Any]:
    p = await start(ada)
    for g in guests:
        r = await join(g, p["code"])
        assert r.status_code == 200, r.text
    return p


# ---- Access ------------------------------------------------------------------------------------


async def test_guests_and_viewers_without_a_profile_get_nothing(cat: Stack) -> None:
    guest = await cat.browser()
    for method, url in [
        ("GET", "/parties?tab=live"),
        ("POST", "/parties"),
        ("POST", "/parties/join"),
        ("GET", "/parties/pt_abcdef"),
        ("GET", "/notifications"),
    ]:
        r = await guest.request(method, f"{API}{url}", json={})
        assert r.status_code == 401, (url, r.text)


async def test_a_party_you_are_not_part_of_reads_as_not_found(ada: Browser, bayo: Browser) -> None:
    p = await start(ada)
    r = await bayo.get(f"{API}/parties/{p['id']}")
    assert r.status_code == 404 and r.json()["error"]["code"] == "PARTY_NOT_FOUND"
    assert (await bayo.get(f"{API}/parties/pt_doesnotexist")).json()["error"]["code"] == (
        "PARTY_NOT_FOUND"
    )
    for tab in ("invites", "live", "upcoming", "hosting", "past"):
        assert (await bayo.get(f"{API}/parties", params={"tab": tab})).json()["items"] == []


async def test_starting_a_party_gives_the_host_a_code_and_nobody_else(
    ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    assert p["role"] == "host" and p["status"] == "live" and CODE.match(p["code"])
    assert p["max_members"] == 4 and p["me"] and p["call"]["available"]
    joined = (await join(bayo, p["code"])).json()
    assert joined["status"] == "joined" and joined["party"]["code"] is None
    assert joined["party"]["role"] == "member"
    hosting = (await ada.get(f"{API}/parties", params={"tab": "hosting"})).json()["items"]
    assert [x["id"] for x in hosting] == [p["id"]]
    assert [m["name"] for m in hosting[0]["members"]] == ["Bayo"]
    # Nobody's email or account id reaches the client.
    assert "bayo@example.com" not in str(hosting) and "@" not in str(hosting[0]["members"])


async def test_kids_profiles_cannot_host(ada: Browser) -> None:
    await kids_profile(ada)
    r = await ada.post(f"{API}/parties", json={"title_id": MATURE})
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_KIDS_CANNOT_HOST"


async def test_a_scheduled_party_must_start_within_30_days(ada: Browser) -> None:
    r = await ada.post(
        f"{API}/parties", json={"title_id": FILM, "starts_at": "2099-01-01T00:00:00Z"}
    )
    assert r.status_code == 422
    soon = parties.iso(parties.now().replace(microsecond=0) + timedelta(hours=2))
    p = await start(ada, starts_at=soon)
    assert p["status"] == "scheduled"
    upcoming = (await ada.get(f"{API}/parties", params={"tab": "upcoming"})).json()["items"]
    assert [x["id"] for x in upcoming] == [p["id"]]


# ---- Codes -------------------------------------------------------------------------------------


async def test_every_bad_code_gets_the_same_answer_and_tries_are_limited(
    ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    r = await bayo.post(f"{API}/parties/join", json={"code": p["code"]})
    assert r.status_code == 400 and r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    answers = set()
    for bad in ("GLOW-AAAA-AAAA", "nonsense", "GLOW-0O1I-LLLL"):
        r = await join(bayo, bad)
        answers.add((r.status_code, r.json()["error"]["code"], r.json()["error"]["message"]))
    assert answers == {(404, "PARTY_CODE_INVALID", "Code not valid or expired.")}
    # Locked out now, even with the right code.
    r = await join(bayo, p["code"])
    assert r.status_code == 429 and r.json()["error"]["code"] == "PARTY_CODE_LOCKED"


async def test_codes_are_case_and_dash_insensitive_and_idempotent(
    ada: Browser, bayo: Browser
) -> None:
    p = await start(ada)
    typed = p["code"].lower().replace("-", " ").removeprefix("glow ")
    first = await join(bayo, typed, key="same-key-123")
    again = await join(bayo, typed, key="same-key-123")
    assert first.status_code == again.status_code == 200
    assert first.json()["party"]["id"] == again.json()["party"]["id"]
    party = (await ada.get(f"{API}/parties/{p['id']}")).json()
    assert len(party["members"]) == 1


async def test_a_regenerated_or_ended_partys_code_stops_working(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    p = await start(ada)
    fresh = (await ada.post(f"{API}/parties/{p['id']}/code")).json()["code"]
    assert fresh != p["code"] and CODE.match(fresh)
    assert (await join(bayo, p["code"])).status_code == 404
    assert (await join(bayo, fresh)).status_code == 200
    assert (await ada.post(f"{API}/parties/{p['id']}/end")).json()["status"] == "ended"
    assert (await join(chi, fresh)).json()["error"]["code"] == "PARTY_CODE_INVALID"


async def test_code_hashes_not_codes_are_stored(ada: Browser) -> None:
    p = await start(ada)
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    from tests.conftest import TEST_DATABASE_URL

    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = (await conn.execute(text("SELECT code_hash, code_sealed FROM party_codes"))).all()
    await engine.dispose()
    assert rows and all(
        p["code"].encode() not in bytes(r[0]) and p["code"] not in r[1] for r in rows
    )


async def test_locked_parties_and_full_parties_refuse_new_people(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    p = await start(ada)
    await ada.patch(f"{API}/parties/{p['id']}", json={"locked": True})
    r = await join(bayo, p["code"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_LOCKED"
    await ada.patch(f"{API}/parties/{p['id']}", json={"locked": False})
    assert (await join(bayo, p["code"])).status_code == 200
    assert (await join(chi, p["code"])).status_code == 200
    dee = await person(cat, "dee@example.com", "Dee")
    assert (await join(dee, p["code"])).status_code == 200
    eve = await person(cat, "eve@example.com", "Eve")
    r = await join(eve, p["code"])
    assert r.status_code == 409 and r.json()["error"]["code"] == "PARTY_FULL"


async def test_code_joins_can_wait_for_the_host(ada: Browser, bayo: Browser) -> None:
    p = await start(ada)
    await ada.patch(f"{API}/parties/{p['id']}", json={"approve_code_joins": True})
    r = (await join(bayo, p["code"])).json()
    assert r["status"] == "pending" and r["party"]["role"] == "pending"
    assert (await bayo.get(f"{API}/parties/{p['id']}/messages")).status_code == 403
    host_view = (await ada.get(f"{API}/parties/{p['id']}")).json()
    [request] = host_view["requests"]
    r = await ada.post(f"{API}/parties/{p['id']}/requests/{request['id']}/approve")
    assert r.status_code == 200 and [m["name"] for m in r.json()["members"]] == ["Bayo"]
    assert (await bayo.get(f"{API}/parties/{p['id']}")).json()["role"] == "member"


async def test_someone_removed_cannot_come_back_with_the_code(
    ada: Browser, bayo: Browser, sfu: FakeSFU
) -> None:
    p = await live_party(ada, bayo)
    member = (await ada.get(f"{API}/parties/{p['id']}")).json()["members"][0]["id"]
    r = await bayo.delete(f"{API}/parties/{p['id']}/members/{member}")
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_HOST_ONLY"
    r = await ada.delete(f"{API}/parties/{p['id']}/members/{member}")
    assert r.status_code == 200 and r.json()["members"] == []
    assert ("remove", f"party-{p['id']}", member) in sfu.calls
    assert (await bayo.get(f"{API}/parties/{p['id']}")).status_code == 404
    assert (await join(bayo, p["code"])).json()["error"]["code"] == "PARTY_CODE_INVALID"


# ---- Invites -----------------------------------------------------------------------------------


async def test_inviting_by_email_reaches_people_who_take_invites(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    p = await start(ada, emails=["bayo@example.com"])
    [entry] = p["invited"]
    assert entry["name"] == "b•••@example.com"
    [invite] = (await bayo.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    assert invite["id"] == p["id"] and invite["role"] == "invited" and invite["code"] is None
    notes = (await bayo.get(f"{API}/notifications")).json()
    assert notes["unread"] == 1 and notes["items"][0]["actionable"]
    assert any(
        q[0]["template"] == "party_invite" and q[0]["to"] == "bayo@example.com" for q in cat.outbox
    )
    accepted = (await bayo.post(f"{API}/parties/{p['id']}/accept")).json()
    assert accepted["role"] == "member"
    notes = (await bayo.get(f"{API}/notifications")).json()
    assert notes["unread"] == 0 and not notes["items"][0]["actionable"]


async def test_an_email_invite_says_nothing_about_who_has_an_account(
    cat: Stack, ada: Browser
) -> None:
    await person(cat, "shy@example.com", "Shy", invites="following")
    before = len(cat.outbox)
    p = await start(ada, emails=["shy@example.com", "nobody@example.com"])
    assert sorted(i["name"] for i in p["invited"]) == ["n•••@example.com", "s•••@example.com"]
    # Neither gets anything: one has no account, the other only takes invites from people
    # they've been in a party with.
    assert not [q for q in cat.outbox[before:] if q[0]["template"] == "party_invite"]


async def test_nobody_means_nobody_and_blocks_hide_invites(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    closed = await person(cat, "closed@example.com", "Closed", invites="nobody")
    await start(ada, emails=["closed@example.com"])
    assert (await closed.get(f"{API}/parties", params={"tab": "invites"})).json()["items"] == []
    # A party-mate can be invited by name; once they block the host, invites stop.
    p = await live_party(ada, bayo)
    await ada.post(f"{API}/parties/{p['id']}/end")
    people = (await ada.get(f"{API}/parties/people")).json()["items"]
    assert [x["name"] for x in people] == ["Bayo"]
    second = await start(ada, people=[people[0]["id"]])
    assert [
        i["id"]
        for i in (await bayo.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    ] == [second["id"]]
    await calm()
    r = await ada.post(f"{API}/parties/{second['id']}/messages", json={"text": "hello Bayo"})
    assert r.status_code == 201
    await bayo.post(f"{API}/parties/{second['id']}/accept")
    r = await bayo.post(f"{API}/parties/{second['id']}/messages/{r.json()['id']}/block-author")
    assert r.status_code == 200, r.text
    third = await start(ada, emails=["bayo@example.com"])
    assert third["id"] not in [
        i["id"]
        for i in (await bayo.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    ]
    assert (await ada.get(f"{API}/parties/people")).json()["items"] == []


async def test_people_you_have_not_watched_with_cannot_be_invited_by_id(ada: Browser) -> None:
    r = await ada.post(f"{API}/parties", json={"title_id": FILM, "people": ["pu_0000"]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "INVITE_NOT_ALLOWED"


async def test_declining_an_invite_hides_the_party(ada: Browser, bayo: Browser) -> None:
    p = await start(ada, emails=["bayo@example.com"])
    assert (await bayo.post(f"{API}/parties/{p['id']}/decline")).status_code == 204
    assert (await bayo.get(f"{API}/parties/{p['id']}")).status_code == 404
    r = await bayo.post(f"{API}/parties/{p['id']}/accept")
    assert r.status_code == 404


# ---- Kids --------------------------------------------------------------------------------------


async def test_kids_join_only_their_own_households_parties(ada: Browser, bayo: Browser) -> None:
    other = await start(bayo, emails=["ada@example.com"])
    await kids_profile(ada)
    # The kids profile sees no invite from another account and cannot use a code.
    assert (await ada.get(f"{API}/parties", params={"tab": "invites"})).json()["items"] == []
    r = await join(ada, other["code"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_KIDS_INVITE_ONLY"
    assert (await ada.post(f"{API}/parties/{other['id']}/accept")).status_code == 404


async def test_a_household_invite_lets_a_kids_profile_in_without_a_call(
    ada: Browser,
) -> None:
    profiles = (await ada.get(f"{API}/profiles")).json()["items"]
    grown = profiles[0]["id"]
    p = await start(ada, household=True)
    await kids_profile(ada)
    [invite] = (await ada.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    assert invite["id"] == p["id"]
    joined = (await ada.post(f"{API}/parties/{p['id']}/accept")).json()
    assert joined["role"] == "member" and joined["call"] == {
        "available": False,
        "reason": "KIDS_PROFILE",
        "video_slots": 0,
    }
    r = await ada.post(f"{API}/parties/{p['id']}/call/token")
    assert r.status_code == 403 and r.json()["error"]["code"] == "CALL_NOT_FOR_KIDS"
    # The host can't hand the party to a kids profile.
    await ada.post(f"{API}/profiles/{grown}/select")
    kid = (await ada.get(f"{API}/parties/{p['id']}")).json()["members"][0]["id"]
    r = await ada.post(f"{API}/parties/{p['id']}/transfer", json={"member_id": kid})
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_KIDS_CANNOT_HOST"


# ---- Playback ----------------------------------------------------------------------------------


async def test_only_the_host_moves_the_film_unless_control_is_shared(
    ada: Browser, bayo: Browser
) -> None:
    p = await live_party(ada, bayo)
    r = await bayo.put(
        f"{API}/parties/{p['id']}/playback", json={"position_sec": 30, "playing": True}
    )
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_HOST_ONLY"
    r = await ada.put(
        f"{API}/parties/{p['id']}/playback", json={"position_sec": 120.5, "playing": True}
    )
    assert r.status_code == 200 and r.json()["position_sec"] == 120.5
    seen = (await bayo.get(f"{API}/parties/{p['id']}")).json()["playback"]
    assert seen["playing"] and 120.5 <= seen["position_sec"] < 125
    await ada.patch(f"{API}/parties/{p['id']}", json={"shared_control": True})
    r = await bayo.put(
        f"{API}/parties/{p['id']}/playback", json={"position_sec": 10, "playing": False}
    )
    assert r.status_code == 200
    # Past the end is the end.
    r = await ada.put(
        f"{API}/parties/{p['id']}/playback",
        json={"position_sec": 99_999 % 86_400, "playing": False},
    )
    assert r.json()["position_sec"] <= 88 * 60


async def test_playback_events_carry_the_server_time(
    ada: Browser, bayo: Browser, cat: Stack
) -> None:
    p = await live_party(ada, bayo)
    redis = cat.app.state.redis
    await ada.put(f"{API}/parties/{p['id']}/playback", json={"position_sec": 5, "playing": True})
    from app.realtime import bus

    events = (await bus.since(redis, f"party:{p['id']}", None, 50)).events
    syncs = [e for _id, e in events if e["type"] == "sync"]
    assert syncs and syncs[-1]["playback"]["position_sec"] == 5 and syncs[-1]["server_time"]


# ---- Host transfer and ending ------------------------------------------------------------------


async def test_the_host_can_hand_over_and_the_new_host_takes_control(
    ada: Browser, bayo: Browser
) -> None:
    p = await live_party(ada, bayo)
    bayo_id = (await ada.get(f"{API}/parties/{p['id']}")).json()["members"][0]["id"]
    r = await ada.post(f"{API}/parties/{p['id']}/transfer", json={"member_id": bayo_id})
    assert r.status_code == 200 and r.json()["role"] == "member"
    mine = (await bayo.get(f"{API}/parties/{p['id']}")).json()
    assert mine["role"] == "host" and mine["code"]
    assert (
        await ada.put(
            f"{API}/parties/{p['id']}/playback", json={"position_sec": 1, "playing": True}
        )
    ).status_code == 403


async def test_when_the_host_leaves_the_longest_present_member_hosts(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    p = await live_party(ada, bayo, chi)
    redis = cat.app.state.redis
    view = (await ada.get(f"{API}/parties/{p['id']}")).json()
    ids = {m["name"]: m for m in view["members"]}
    assert set(ids) == {"Bayo", "Chi"}
    # Chi has been in the room longer than Bayo; both are here.
    async with cat.app.state.db.sessionmaker() as db:
        from sqlalchemy import select

        from app.modules.parties.models import PartyMember

        rows = list(await db.scalars(select(PartyMember).where(PartyMember.party_id == p["id"])))
    by_name = {parties.person_id(cat.app.state.settings, r.profile_id): r for r in rows}
    chi_row = by_name[ids["Chi"]["id"]]
    bayo_row = by_name[ids["Bayo"]["id"]]
    now = time.time()
    # Presence is ordered by last check-in, oldest first: Chi checked in earlier, Bayo just now.
    await presence.touch(redis, p["id"], str(chi_row.profile_id), now - 20)
    await presence.touch(redis, p["id"], str(bayo_row.profile_id), now - 5)
    assert (await ada.post(f"{API}/parties/{p['id']}/leave")).status_code == 204
    assert (await chi.get(f"{API}/parties/{p['id']}")).json()["role"] == "host"
    assert (await bayo.get(f"{API}/parties/{p['id']}")).json()["role"] == "member"


async def test_a_host_who_goes_quiet_hands_over_on_the_next_settle(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    p = await live_party(ada, bayo)
    settings = cat.app.state.settings
    redis = cat.app.state.redis
    async with cat.app.state.db.sessionmaker() as db:
        from sqlalchemy import select

        from app.modules.parties.models import PartyMember

        rows = {
            r.role: r
            for r in await db.scalars(select(PartyMember).where(PartyMember.party_id == p["id"]))
        }
    now = time.time()
    stale = settings.party_presence_stale_seconds
    await presence.touch(redis, p["id"], str(rows["host"].profile_id), now - stale - 5)
    await presence.touch(redis, p["id"], str(rows["member"].profile_id), now)
    async with cat.app.state.db.sessionmaker() as db:
        assert await parties.settle(db, redis, settings, p["id"]) == "host"
    assert (await bayo.get(f"{API}/parties/{p['id']}")).json()["role"] == "host"
    # The host came back: nothing more moves.
    async with cat.app.state.db.sessionmaker() as db:
        await redis.delete(f"party:settle:{p['id']}")
        assert await parties.settle(db, redis, settings, p["id"]) is None


async def test_a_party_ends_cleanly_when_everyone_leaves(
    cat: Stack, ada: Browser, bayo: Browser, sfu: FakeSFU
) -> None:
    p = await live_party(ada, bayo)
    await calm()
    await ada.post(f"{API}/parties/{p['id']}/messages", json={"text": "What a scene"})
    await ada.post(f"{API}/parties/{p['id']}/reactions", json={"emoji": "🔥"})
    await bayo.post(f"{API}/parties/{p['id']}/leave")
    await cat.app.state.redis.delete(f"party:settle:{p['id']}")
    await ada.post(f"{API}/parties/{p['id']}/leave")
    ended = (await ada.get(f"{API}/parties/{p['id']}")).json()
    assert ended["status"] == "ended" and ended["role"] == "member"
    recap = ended["recap"]
    assert {a["name"] for a in recap["attendees"]} == {"Ada", "Bayo"}
    assert recap["top_reactions"] == [{"emoji": "🔥", "count": 1}]
    assert recap["highlights"][0]["text"] == "What a scene"
    assert ("close", f"party-{p['id']}") in sfu.calls
    past = (await bayo.get(f"{API}/parties", params={"tab": "past"})).json()["items"]
    assert [x["id"] for x in past] == [p["id"]]


async def test_only_scheduled_parties_cancel_and_cancelling_tells_people(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    live = await start(ada)
    r = await ada.post(f"{API}/parties/{live['id']}/cancel")
    assert r.status_code == 409 and r.json()["error"]["code"] == "PARTY_STARTED"
    later = parties.iso(parties.now() + timedelta(hours=3))
    p = await start(ada, starts_at=later, emails=["bayo@example.com"])
    r = await bayo.post(f"{API}/parties/{p['id']}/cancel")
    assert r.status_code == 403
    assert (await ada.post(f"{API}/parties/{p['id']}/cancel")).json()["status"] == "cancelled"
    kinds = [n["kind"] for n in (await bayo.get(f"{API}/notifications")).json()["items"]]
    assert "party_cancelled" in kinds
    assert any(q[0]["template"] == "party_cancelled" for q in cat.outbox)


async def test_watch_again_invites_the_same_people(ada: Browser, bayo: Browser) -> None:
    p = await live_party(ada, bayo)
    assert (await ada.post(f"{API}/parties/{p['id']}/watch-again")).status_code == 409
    await ada.post(f"{API}/parties/{p['id']}/end")
    again = await ada.post(f"{API}/parties/{p['id']}/watch-again")
    assert again.status_code == 201
    invites = (await bayo.get(f"{API}/parties", params={"tab": "invites"})).json()["items"]
    assert [i["id"] for i in invites] == [again.json()["id"]]


# ---- Chat --------------------------------------------------------------------------------------


async def test_chat_uses_the_circle_filters_and_slow_mode(ada: Browser, bayo: Browser) -> None:
    p = await live_party(ada, bayo)
    await calm()
    r = await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "visit spam.com now"})
    assert r.status_code == 422
    await calm()
    first = await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "Here we go"})
    assert first.status_code == 201 and first.json()["mine"]
    r = await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "Again!"})
    assert r.status_code == 429 and r.json()["error"]["code"] == "SLOW_MODE"
    await calm()
    reply = await ada.post(
        f"{API}/parties/{p['id']}/messages",
        json={"text": "Finally", "reply_to": first.json()["id"]},
    )
    assert reply.json()["reply_to"]["text"] == "Here we go"
    texts = [
        m["text"]
        for m in (await bayo.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
        if m["kind"] == "chat"
    ]
    assert texts == ["Here we go", "Finally"]


async def test_the_host_can_mute_someone_in_chat(ada: Browser, bayo: Browser) -> None:
    p = await live_party(ada, bayo)
    bayo_id = (await ada.get(f"{API}/parties/{p['id']}")).json()["members"][0]["id"]
    r = await ada.put(f"{API}/parties/{p['id']}/members/{bayo_id}/mute", json={"muted": True})
    assert r.json()["muted"] == [bayo_id]
    assert (await bayo.get(f"{API}/parties/{p['id']}")).json()["muted"] == [bayo_id]
    await calm()
    r = await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "Can I speak"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_MUTED"


async def test_reports_hide_a_message_and_blocks_hide_its_author(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    p = await live_party(ada, bayo, chi)
    await calm()
    m = (await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "Rude words"})).json()
    r = await bayo.post(
        f"{API}/parties/{p['id']}/messages/{m['id']}/report", json={"reason": "abuse"}
    )
    assert r.status_code == 422
    await chi.post(f"{API}/parties/{p['id']}/messages/{m['id']}/block-author")
    assert [
        x["id"]
        for x in (await chi.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
        if x["kind"] == "chat"
    ] == []
    assert [
        x["id"]
        for x in (await ada.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
        if x["kind"] == "chat"
    ] == [m["id"]]
    for reporter in (ada, chi):
        r = await reporter.post(
            f"{API}/parties/{p['id']}/messages/{m['id']}/report", json={"reason": "abuse"}
        )
        assert r.status_code in (204, 404)
    assert [
        x
        for x in (await ada.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
        if x["kind"] == "chat"
    ] == []


async def test_people_outside_the_room_cannot_read_or_write_chat(
    ada: Browser, bayo: Browser
) -> None:
    p = await start(ada, emails=["bayo@example.com"])
    assert (await bayo.get(f"{API}/parties/{p['id']}/messages")).status_code == 403
    r = await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "hi"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "PARTY_NOT_JOINED"
    r = await bayo.post(f"{API}/parties/{p['id']}/reactions", json={"emoji": "🔥"})
    assert r.status_code == 403
    r = await ada.post(f"{API}/parties/{p['id']}/reactions", json={"emoji": "💜"})
    assert r.status_code == 422


# ---- The call ----------------------------------------------------------------------------------


async def test_call_tokens_are_for_members_and_start_without_a_camera(
    ada: Browser, bayo: Browser, chi: Browser
) -> None:
    p = await live_party(ada, bayo)
    assert (await chi.post(f"{API}/parties/{p['id']}/call/token")).status_code == 404
    token = (await bayo.post(f"{API}/parties/{p['id']}/call/token")).json()
    claims = read_jwt("test-secret", token["token"])
    assert claims["video"]["room"] == f"party-{p['id']}" == token["room"]
    assert claims["video"]["canPublishSources"] == ["microphone"] and not token["can_video"]


async def test_camera_slots_are_capped_on_the_server(
    ada: Browser, bayo: Browser, sfu: FakeSFU
) -> None:
    p = await live_party(ada, bayo)
    assert (await ada.put(f"{API}/parties/{p['id']}/call/camera", json={"on": True})).json() == {
        "on": True
    }
    r = await bayo.put(f"{API}/parties/{p['id']}/call/camera", json={"on": True})
    assert r.status_code == 409 and r.json()["error"]["code"] == "CALL_VIDEO_FULL"
    await ada.put(f"{API}/parties/{p['id']}/call/camera", json={"on": False})
    assert (await bayo.put(f"{API}/parties/{p['id']}/call/camera", json={"on": True})).json() == {
        "on": True
    }
    token = (await bayo.post(f"{API}/parties/{p['id']}/call/token")).json()
    assert token["can_video"]
    assert [c[0] for c in sfu.calls if c[0] == "camera"] == ["camera"] * 3


async def test_only_the_host_mutes_people_in_the_call(
    ada: Browser, bayo: Browser, sfu: FakeSFU
) -> None:
    p = await live_party(ada, bayo)
    view = (await ada.get(f"{API}/parties/{p['id']}")).json()
    bayo_id, ada_id = view["members"][0]["id"], view["me"]
    r = await bayo.post(f"{API}/parties/{p['id']}/call/mute", json={"member_id": ada_id})
    assert r.status_code == 403
    r = await ada.post(f"{API}/parties/{p['id']}/call/mute", json={"member_id": bayo_id})
    assert r.json() == {"muted": 1}
    assert (await ada.post(f"{API}/parties/{p['id']}/call/mute-all")).json() == {"muted": 2}
    assert ("mute", f"party-{p['id']}", bayo_id, "audio") in sfu.calls
    assert ("mute_all", f"party-{p['id']}", ada_id) in sfu.calls


# ---- Beat: reminders, live notices, expiry ------------------------------------------------------


async def test_reminders_and_live_notices_go_out_once(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    soon = parties.iso(parties.now() + timedelta(minutes=8))
    p = await start(ada, starts_at=soon, emails=["bayo@example.com"])
    await bayo.post(f"{API}/parties/{p['id']}/accept")
    app = cat.app

    async def tick() -> dict[str, int]:
        async with app.state.db.sessionmaker() as db:
            return await parties.tick(
                db, app.state.redis, app.state.settings, app.state.email_enqueue
            )

    first = await tick()
    assert first["reminded"] == 2 and (await tick())["reminded"] == 0
    await sql(
        "UPDATE parties SET starts_at = now() - interval '1 minute' WHERE id = :id", id=p["id"]
    )
    assert (await tick())["live"] == 1 and (await tick())["live"] == 0
    kinds = [n["kind"] for n in (await bayo.get(f"{API}/notifications")).json()["items"]]
    assert kinds.count("party_reminder") == 1 and kinds.count("party_live") == 1
    await sql(
        "UPDATE parties SET expires_at = now() - interval '1 second' WHERE id = :id", id=p["id"]
    )
    assert (await tick())["ended"] == 1
    assert (await ada.get(f"{API}/parties/{p['id']}")).json()["status"] == "ended"


async def test_marking_notifications_read(ada: Browser, bayo: Browser) -> None:
    await start(ada, emails=["bayo@example.com"])
    [note] = (await bayo.get(f"{API}/notifications")).json()["items"]
    r = await bayo.post(f"{API}/notifications/read", json={"ids": ["not-a-uuid"]})
    assert r.status_code == 422
    assert (
        await bayo.post(f"{API}/notifications/read", json={"ids": [note["id"]]})
    ).status_code == 204
    assert (await bayo.get(f"{API}/notifications")).json()["unread"] == 0
