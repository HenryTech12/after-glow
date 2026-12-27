"""Party requests (D-083): invites from people the invitee doesn't follow arrive as requests they
can accept or ignore, in-app only; the privacy setting can still refuse them. Party chat
reports in the Studio moderation queue (D-084): held, hidden, restored or dismissed by a
moderator, audit-logged; one posting pause for circles and party chat. Allow and deny tests."""

from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from tests.conftest import TEST_DATABASE_URL, Browser, Stack, sql
from tests.test_catalogue_studio_api import staff
from tests.test_parties_api import (
    API,
    calm,
    live_party,
    person,
    start,
)
from tests.test_parties_api import ada as ada
from tests.test_parties_api import bayo as bayo
from tests.test_parties_api import cat as cat
from tests.test_parties_api import chi as chi
from tests.test_parties_api import settings as settings
from tests.test_parties_api import sfu as sfu


async def invites(b: Browser) -> list[dict[str, Any]]:
    return list((await b.get(f"{API}/parties", params={"tab": "invites"})).json()["items"])


async def set_privacy(b: Browser, **privacy: Any) -> Any:
    current = (await b.get(f"{API}/me/settings")).json()
    current["privacy"].update(privacy)
    return await b.put(f"{API}/me/settings", json=current)


async def audit_actions(target_type: str, target_id: str) -> list[str]:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT action FROM audit_logs WHERE target_type = :t AND target_id = :i"
                " ORDER BY created_at, id"
            ),
            {"t": target_type, "i": target_id},
        )
        found = [r[0] for r in rows]
    await engine.dispose()
    return found


# ---- Party requests ----------------------------------------------------------------------------


async def test_settings_keep_party_requests_on_by_default_and_check_the_value(
    cat: Stack,
) -> None:
    b = await person(cat, "shy@example.com", "Shy", invites="following")
    assert (await b.get(f"{API}/me/settings")).json()["privacy"]["party_requests"] is True
    r = await set_privacy(b, party_requests=False)
    assert r.status_code == 200 and r.json()["privacy"]["party_requests"] is False
    r = await set_privacy(b, party_requests="maybe")
    assert r.status_code == 422
    assert r.json()["error"]["details"][0]["loc"] == ["body", "party_requests"]


async def test_a_stranger_s_invite_is_a_party_request_in_app_only(cat: Stack, ada: Browser) -> None:
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    before = len(cat.outbox)
    p = await start(ada, emails=["shy@example.com"])
    # The host sees the same masked entry as for anyone else.
    assert [i["name"] for i in p["invited"]] == ["s•••@example.com"]
    got = await invites(shy)
    assert [(x["id"], x["role"], x["request"]) for x in got] == [(p["id"], "invited", True)]
    # No email for a request: an address can't be used to send someone mail.
    assert not [q for q in cat.outbox[before:] if q[0]["template"] == "party_invite"]
    notes = (await shy.get(f"{API}/notifications")).json()
    assert notes["items"][0]["kind"] == "party_request" and notes["items"][0]["actionable"]
    # Home's "invited to a party soon" banner is only for people you follow.
    home = (await shy.get(f"{API}/parties/home")).json()
    assert home["invite"] is None
    accepted = (await shy.post(f"{API}/parties/{p['id']}/accept")).json()
    assert accepted["role"] == "member" and accepted["request"] is False
    assert (await shy.get(f"{API}/notifications")).json()["unread"] == 0


async def test_ignoring_a_request_is_quiet_and_final(cat: Stack, ada: Browser) -> None:
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    p = await start(ada, emails=["shy@example.com"])
    assert (await shy.post(f"{API}/parties/{p['id']}/decline")).status_code == 204
    assert await invites(shy) == []
    assert (await shy.get(f"{API}/parties/{p['id']}")).status_code == 404
    r = await shy.post(f"{API}/parties/{p['id']}/accept")
    assert r.status_code == 404
    # Nothing is said in the room, and the host's list no longer shows them waiting.
    view = (await ada.get(f"{API}/parties/{p['id']}")).json()
    assert view["invited"] == []
    texts = [
        m["text"] for m in (await ada.get(f"{API}/parties/{p['id']}/messages")).json()["items"]
    ]
    assert not any("Shy" in t for t in texts)


async def test_requests_off_means_strangers_get_nothing(cat: Stack, ada: Browser) -> None:
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    assert (await set_privacy(shy, party_requests=False)).status_code == 200
    p = await start(ada, emails=["shy@example.com"])
    assert [i["name"] for i in p["invited"]] == ["s•••@example.com"]
    assert await invites(shy) == []
    assert (await shy.get(f"{API}/notifications")).json()["items"] == []


async def test_turning_requests_off_hides_the_waiting_ones(cat: Stack, ada: Browser) -> None:
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    p = await start(ada, emails=["shy@example.com"])
    assert [x["id"] for x in await invites(shy)] == [p["id"]]
    await set_privacy(shy, party_requests=False)
    assert await invites(shy) == []
    await set_privacy(shy, party_requests=True)
    assert [x["id"] for x in await invites(shy)] == [p["id"]]
    await set_privacy(shy, who_can_invite="nobody")
    assert await invites(shy) == []


async def test_nobody_and_blocks_still_refuse_requests(cat: Stack, ada: Browser) -> None:
    closed = await person(cat, "closed@example.com", "Closed", invites="nobody")
    await start(ada, emails=["closed@example.com"])
    assert await invites(closed) == []
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    await sql(
        "INSERT INTO user_blocks (blocker_id, blocked_id, label) SELECT s.id, a.id, 'Ada'"
        " FROM users s, users a"
        " WHERE s.email = 'shy@example.com' AND a.email = 'ada@example.com'"
    )
    await start(ada, emails=["shy@example.com"])
    assert await invites(shy) == []


async def test_a_party_mate_s_invite_is_an_ordinary_invite_with_email(
    cat: Stack, ada: Browser
) -> None:
    mate = await person(cat, "mate@example.com", "Mate", invites="following")
    first = await start(ada, emails=["mate@example.com"])
    assert (await invites(mate))[0]["request"] is True
    await mate.post(f"{API}/parties/{first['id']}/accept")
    await ada.post(f"{API}/parties/{first['id']}/end")
    before = len(cat.outbox)
    second = await start(ada, emails=["mate@example.com"])
    got = await invites(mate)
    assert [(x["id"], x["request"]) for x in got] == [(second["id"], False)]
    assert [q for q in cat.outbox[before:] if q[0]["template"] == "party_invite"]


async def test_a_request_lapses_when_the_party_ends(cat: Stack, ada: Browser) -> None:
    shy = await person(cat, "shy@example.com", "Shy", invites="following")
    p = await start(ada, emails=["shy@example.com"])
    await ada.post(f"{API}/parties/{p['id']}/end")
    assert await invites(shy) == []
    assert not (await shy.get(f"{API}/notifications")).json()["items"][0]["actionable"]
    r = await shy.post(f"{API}/parties/{p['id']}/accept")
    assert r.status_code in (404, 409)


# ---- Party chat in the Studio moderation queue -------------------------------------------------


async def reported_message(ada: Browser, bayo: Browser, chi: Browser) -> tuple[str, str]:
    p = await live_party(ada, bayo, chi)
    await calm()
    m = (await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "Rude words"})).json()
    for reporter in (ada, chi):
        r = await reporter.post(
            f"{API}/parties/{p['id']}/messages/{m['id']}/report",
            json={"reason": "abuse", "note": "not ok"},
        )
        assert r.status_code == 204, r.text
    return p["id"], m["id"]


async def test_party_reports_need_the_moderator_role(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    _pid, mid = await reported_message(ada, bayo, chi)
    editor = await staff(cat, "ed@example.com", "editor")
    for b in (ada, editor):
        assert (await b.get(f"{API}/studio/moderation/party-messages")).status_code == 403
        r = await b.post(f"{API}/studio/moderation/party-messages/{mid}", json={"action": "hide"})
        assert r.status_code == 403


async def test_reports_reach_the_queue_held_and_a_moderator_decides(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    pid, mid = await reported_message(ada, bayo, chi)
    # An unreported message never reaches moderators: party rooms are private.
    await calm()
    quiet = (await ada.post(f"{API}/parties/{pid}/messages", json={"text": "Lovely scene"})).json()
    mod = await staff(cat, "mod@example.com", "moderator")
    url = f"{API}/studio/moderation/party-messages"
    r = await mod.get(url)
    assert r.status_code == 200 and r.headers["cache-control"] == "private, no-store"
    items = r.json()["items"]
    assert [(i["id"], i["status"], i["author_name"]) for i in items] == [(mid, "held", "Bayo")]
    assert items[0]["reports"] == [{"reason": "abuse", "count": 2}]
    assert items[0]["notes"] == ["not ok", "not ok"] and items[0]["title_name"]
    assert "email" not in str(items[0])
    assert [i["id"] for i in (await mod.get(url, params={"state": "held"})).json()["items"]] == [
        mid
    ]
    r = await mod.post(f"{url}/{quiet['id']}", json={"action": "hide"})
    assert r.status_code == 404 and r.json()["error"]["code"] == "MESSAGE_NOT_FOUND"
    # Kept: back in the chat, reports answered.
    r = await mod.post(f"{url}/{mid}", json={"action": "dismiss", "note": "banter"})
    assert r.status_code == 200 and r.json()["status"] == "visible"
    assert (await mod.get(url)).json()["items"] == []
    chat = (await chi.get(f"{API}/parties/{pid}/messages")).json()["items"]
    assert mid in [m["id"] for m in chat]
    # Hidden for good.
    r = await mod.post(f"{url}/{mid}", json={"action": "hide"})
    assert r.status_code == 200 and r.json()["status"] == "hidden"
    assert [i["id"] for i in (await mod.get(url, params={"state": "hidden"})).json()["items"]] == [
        mid
    ]
    chat = (await chi.get(f"{API}/parties/{pid}/messages")).json()["items"]
    assert mid not in [m["id"] for m in chat]
    # And restored.
    r = await mod.post(f"{url}/{mid}", json={"action": "restore"})
    assert r.status_code == 200 and r.json()["status"] == "visible"
    actions = await audit_actions("party_message", mid)
    assert actions == ["party.message.dismiss", "party.message.hide", "party.message.restore"]


async def test_a_pause_from_party_chat_covers_circles_too(
    cat: Stack, ada: Browser, bayo: Browser, chi: Browser
) -> None:
    pid, mid = await reported_message(ada, bayo, chi)
    mod = await staff(cat, "mod@example.com", "moderator")
    r = await mod.post(
        f"{API}/studio/moderation/bans",
        json={"comment_id": mid, "days": 1, "reason": "Party chat: abuse"},
    )
    assert r.status_code == 201 and r.json()["name"]
    await calm()
    r = await bayo.post(f"{API}/parties/{pid}/messages", json={"text": "hello again"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "CHAT_PAUSED"
    assert "until" in r.json()["error"]["details"]
    # Others still chat.
    assert (await chi.post(f"{API}/parties/{pid}/messages", json={"text": "hi"})).status_code == 201
    ban_id = (await mod.get(f"{API}/studio/moderation/bans")).json()["items"][0]["id"]
    assert (await mod.delete(f"{API}/studio/moderation/bans/{ban_id}")).status_code == 204
    await calm()
    r = await bayo.post(f"{API}/parties/{pid}/messages", json={"text": "sorry everyone"})
    assert r.status_code == 201


async def test_a_pause_needs_a_reported_party_message(
    cat: Stack, ada: Browser, bayo: Browser
) -> None:
    p = await live_party(ada, bayo)
    await calm()
    m = (await bayo.post(f"{API}/parties/{p['id']}/messages", json={"text": "fine"})).json()
    mod = await staff(cat, "mod@example.com", "moderator")
    r = await mod.post(
        f"{API}/studio/moderation/bans", json={"comment_id": m["id"], "days": 1, "reason": "x"}
    )
    assert r.status_code == 404
