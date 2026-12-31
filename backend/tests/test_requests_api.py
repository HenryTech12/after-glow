"""Film requests (D-092): who may ask, what counts as the same film, the Studio's demand groups
(link, decline, reopen; never who asked), and the arrivals check that notifies each requester
once, when the film is watchable for them."""

from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.modules.requests.service import arrivals, demand_key
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, sql
from tests.test_catalogue_api import OKADA, seed
from tests.test_catalogue_studio_api import staff
from tests.test_playback_api import one

R = "/api/v1/requests"
S = "/api/v1/studio/requests"


async def run_arrivals(stack: Stack) -> int:
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            return await arrivals(
                db, get_settings(), lambda payload, queue: stack.outbox.append((payload, queue))
            )
    finally:
        await engine.dispose()


async def ask(b: Browser, **body: Any) -> Any:
    return await b.post(R, json=body)


def test_the_same_film_however_it_is_typed() -> None:
    assert demand_key("The Wedding Party") == "wedding party"
    assert demand_key("  wedding   PARTY!! ") == "wedding party"
    assert demand_key("Àjọ̀ Lagos") == "ajo lagos"
    assert demand_key("2 Weeks in Lagos") == "2 weeks in lagos"
    assert demand_key("A") == "a"  # an article alone stays


async def test_only_accounts_ask_and_text_is_checked(stack: Stack) -> None:
    await seed()
    guest = await stack.browser()
    assert (await ask(guest, title_text="Lagos Nights")).status_code == 401
    ada = await stack.signup()
    assert (await ask(ada)).status_code == 422  # neither a name nor a title
    assert (await ask(ada, title_text="Lagos Nights", title_id=OKADA)).status_code == 422
    r = await ask(ada, title_text="Lagos Nights", note="see https://example.com")
    assert r.json()["error"]["code"] == "REQUEST_FILTERED"
    # A film already here for this viewer: say so, with where it is.
    here = await ask(ada, title_text="okada kings")
    assert here.status_code == 409
    assert here.json()["error"]["code"] == "REQUEST_ALREADY_AVAILABLE"
    assert here.json()["error"]["details"]["slug"] == "okada-kings"


async def test_asking_again_returns_the_same_request(stack: Stack) -> None:
    await seed()
    ada = await stack.signup()
    first = await ask(ada, title_text="The Lagos Nights", year=2019, note="My aunt loved it")
    assert first.status_code == 201, first.text
    body = first.json()
    assert body["status"] == "open" and body["kind"] == "text" and body["title"] is None
    again = await ask(ada, title_text="lagos nights")
    assert again.status_code == 200 and again.json()["id"] == body["id"]
    assert again.json()["already_requested"] is True and body["already_requested"] is False
    mine = (await ada.get(R)).json()["items"]
    assert [m["id"] for m in mine] == [body["id"]]
    # Withdrawn: gone, and only by its owner.
    bo = await stack.signup("bo@example.com", "Bo")
    assert (await bo.delete(f"{R}/{body['id']}")).status_code == 404
    assert (await ada.delete(f"{R}/{body['id']}")).status_code == 204
    assert (await ada.get(R)).json()["items"] == []


async def test_a_title_out_of_region_arrives_and_is_notified_once(stack: Stack) -> None:
    await seed()
    ada = await stack.signup()
    # Available here: nothing to request.
    assert (await ask(ada, title_id=OKADA)).status_code == 409
    assert (await ask(ada, title_id="ttl_nope")).status_code == 404
    # Okada Kings leaves Nigeria (the default territory): now it can be requested.
    await sql("INSERT INTO licence_territories VALUES (:t, 'NG')", t=OKADA)
    r = await ask(ada, title_id=OKADA)
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "linked" and r.json()["title"] is None
    assert len((await ada.get(R, params={"title_id": OKADA})).json()["items"]) == 1
    assert await run_arrivals(stack) == 0
    # Back in Nigeria: arrived, with one notice and one email.
    await sql("DELETE FROM licence_territories WHERE title_id = :t", t=OKADA)
    assert await run_arrivals(stack) == 1
    assert await run_arrivals(stack) == 0
    item = (await ada.get(R)).json()["items"][0]
    assert item["status"] == "arrived" and item["title"]["slug"] == "okada-kings"
    notices = (await ada.get("/api/v1/notifications")).json()["items"]
    assert [n["title"] for n in notices if n["kind"] == "request_arrived"] == [
        "Okada Kings is here"
    ]
    # The email can wait: it goes in Ada's daily digest (D-143), not straight out.
    assert not [p for p, _ in stack.outbox if p.get("template") == "request_arrived"]
    async with stack.app.state.db.sessionmaker() as db:
        rows = (await db.execute(text("SELECT category, title FROM email_digest_items"))).all()
    assert [tuple(r) for r in rows] == [("requests", "Okada Kings is here")]


async def test_kids_profiles_cannot_request_titles_above_their_age(stack: Stack) -> None:
    await seed()
    ada = await stack.signup()
    kid = await ada.post("/api/v1/profiles", json={"name": "Tolu", "kids": True})
    assert kid.status_code == 201, kid.text
    assert (await ada.post(f"/api/v1/profiles/{kid.json()['id']}/select")).status_code == 200
    r = await ask(ada, title_id=OKADA)  # 16+
    assert r.status_code == 403 and r.json()["error"]["code"] == "REQUEST_NOT_ALLOWED"


async def test_the_studio_sees_demand_links_and_requesters_hear_about_it(stack: Stack) -> None:
    await seed()
    viewers = [await stack.signup(f"v{i}@example.com", f"V{i}") for i in range(3)]
    for i, b in enumerate(viewers):
        r = await ask(
            b, title_text=["Okada King", "okada  king!", "The Okada King"][i], note=f"n{i}"
        )
        assert r.status_code == 201, r.text
    await ask(viewers[0], title_text="Harbour Lights")
    # Viewers and creators can't read demand; moderators can, but only editors act.
    assert (await viewers[0].get(S)).status_code == 403
    mod = await staff(stack, "mod@example.com", "moderator")
    ed = await staff(stack, "ed@example.com", "editor")
    d = (await mod.get(S)).json()
    assert d["totals"]["requests"] == 4 and d["totals"]["groups"] == 2
    top = d["groups"][0]
    assert top["key"] == "okada king" and top["requests"] == 3 and top["status"] == "open"
    assert top["countries"] == [{"country": "NG", "requests": 3}]
    assert top["notes"] == ["n2", "n1", "n0"]
    assert "email" not in str(d) and "user" not in str(d)
    # A close catalogue name is suggested.
    assert [s["id"] for s in top["suggestions"]][:1] == [OKADA]
    link = {"key": "okada king", "title_id": OKADA}
    assert (await mod.post(f"{S}/link", json=link)).status_code == 403
    assert (await ed.post(f"{S}/link", json={**link, "key": "nope"})).status_code == 404
    assert (await ed.post(f"{S}/link", json=link)).json() == {"requests": 3}
    audit = await one("SELECT count(*) FROM audit_logs WHERE action = 'requests.linked'")
    assert audit[0] == 1
    linked = (await ed.get(S, params={"status": "linked"})).json()["groups"]
    assert [(g["key"], g["title"]["id"]) for g in linked] == [("okada king", OKADA)]
    # A later request for the same film joins the linked group.
    late = await stack.signup("late@example.com", "Late")
    assert (await ask(late, title_text="Okada king")).json()["status"] == "linked"
    # Okada Kings is available, so every linked request arrives at the next check.
    assert await run_arrivals(stack) == 4
    # Declined, with a reason each requester sees; reopened again.
    assert (
        await ed.post(f"{S}/decline", json={"key": "harbour lights", "reason": "x"})
    ).status_code == 422
    r = await ed.post(f"{S}/decline", json={"key": "harbour lights", "reason": "No rights yet."})
    assert r.json() == {"requests": 1}
    mine = {m["title_text"]: m for m in (await viewers[0].get(R)).json()["items"]}
    assert mine["Harbour Lights"]["status"] == "declined"
    assert mine["Harbour Lights"]["decline_reason"] == "No rights yet."
    assert mine["Okada King"]["status"] == "arrived"
    assert (await ed.post(f"{S}/reopen", json={"key": "harbour lights"})).json() == {"requests": 1}
    assert (await ed.get(S, params={"status": "open"})).json()["groups"][0]["key"] == (
        "harbour lights"
    )
    # Search and period.
    assert [g["key"] for g in (await ed.get(S, params={"q": "harb"})).json()["groups"]] == [
        "harbour lights"
    ]
    assert (await ed.get(S, params={"days": "5"})).status_code == 422
    assert (await ed.get(S, params={"days": "all"})).json()["days"] is None


async def test_requests_are_rate_limited(stack: Stack, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.rate_limit import Limit
    from app.modules.requests import service

    monkeypatch.setattr(service, "REQUEST_LIMIT", Limit("film-request-test", 2, 60))
    await seed()
    ada = await stack.signup()
    assert (await ask(ada, title_text="One Film")).status_code == 201
    assert (await ask(ada, title_text="Two Film")).status_code == 201
    assert (await ask(ada, title_text="One Film")).status_code == 200  # a repeat costs nothing
    assert (await ask(ada, title_text="Three Film")).status_code == 429
