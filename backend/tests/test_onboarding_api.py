"""Producer onboarding (P1, D-101 to D-103, D-105): the "Submit your film" open call, the
online non-exclusive licence with its music and cast declarations and its revenue share, and
the review gate."""

import hashlib
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.modules.onboarding import agreement
from tests.conftest import TEST_DATABASE_URL, Browser, Stack, grant, sql
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import new_title, staff

API = "/api/v1"
S = f"{API}/studio"


def application(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "legal_name": "Ada Okafor",
        "company": "Ada Films Ltd",
        "applicant_role": "producer",
        "country": "NG",
        "phone": "+234 801 234 5678",
        "website": "https://adafilms.example.org",
        "film_title": "Ọmọ Ìyá Mi",
        "film_kind": "movie",
        "film_year": 2025,
        "film_language": "yo",
        "synopsis": "Two sisters run a buka in Ibadan and fall out over a recipe.",
        "screener_url": "https://vimeo.example.org/123",
        "rights_statement": "own_all",
        "note": "",
        "confirmed": True,
    }
    body.update(changes)
    return body


def acceptance(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "agreement_version": agreement.CURRENT.version,
        "revenue_share_pct": 60,
        "effective_from": None,
        "licensor": "Ada Films Ltd",
        "signer_name": "Ada Okafor",
        "signer_capacity": "Managing director",
        "territory_mode": "worldwide",
        "territories": [],
        "term_years": 3,
        "downloads": True,
        "clips": False,
        "guest_playback": False,
        "translation": True,
        "music_basis": "original",
        "music_tracks": [],
        "music_confirmed": True,
        "cast_consent": True,
        "minors": False,
        "guardian_consent": False,
        "authorised": True,
    }
    body.update(changes)
    return body


async def rows(statement: str, **params: object) -> list[Any]:
    engine = create_async_engine(TEST_DATABASE_URL)
    try:
        async with engine.connect() as conn:
            return list((await conn.execute(text(statement), params)).all())
    finally:
        await engine.dispose()


# ---- The open call --------------------------------------------------------------------------


async def test_applying_needs_an_account_with_a_verified_email(stack: Stack) -> None:
    guest = await stack.browser()
    assert (await guest.post(f"{API}/producer-applications", json=application())).status_code == 401
    b = await stack.signup()
    await sql("UPDATE users SET email_verified_at = NULL")
    r = await b.post(f"{API}/producer-applications", json=application())
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "EMAIL_NOT_VERIFIED"


async def test_one_application_at_a_time_and_it_can_be_withdrawn(stack: Stack) -> None:
    b = await stack.signup()
    r = await b.get(f"{API}/producer-applications/me")
    assert r.json() == {"application": None, "is_creator": False, "can_apply": True}
    r = await b.post(f"{API}/producer-applications", json=application(confirmed=False))
    assert r.status_code == 422
    r = await b.post(f"{API}/producer-applications", json=application(website="http://x.org"))
    assert r.status_code == 422
    r = await b.post(f"{API}/producer-applications", json=application())
    assert r.status_code == 201, r.text
    first = r.json()
    assert first["status"] == "pending"
    r = await b.post(f"{API}/producer-applications", json=application())
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "APPLICATION_PENDING"
    me = (await b.get(f"{API}/producer-applications/me")).json()
    assert me["application"]["id"] == first["id"]
    assert me["can_apply"] is False
    r = await b.post(f"{API}/producer-applications/{first['id']}/withdraw")
    assert r.status_code == 204
    assert (await b.post(f"{API}/producer-applications/{first['id']}/withdraw")).status_code == 409
    assert (await b.post(f"{API}/producer-applications", json=application())).status_code == 201


async def test_people_cannot_withdraw_or_see_each_others_applications(stack: Stack) -> None:
    ada = await stack.signup()
    bola = await stack.signup("bola@example.com", "Bola")
    mine = (await ada.post(f"{API}/producer-applications", json=application())).json()
    r = await bola.post(f"{API}/producer-applications/{mine['id']}/withdraw")
    assert r.status_code == 404
    assert (await bola.get(f"{API}/producer-applications/me")).json()["application"] is None


async def test_applications_are_rate_limited(stack: Stack) -> None:
    b = await stack.signup()
    for _ in range(5):
        r = await b.post(f"{API}/producer-applications", json=application())
        assert r.status_code == 201, r.text
        await b.post(f"{API}/producer-applications/{r.json()['id']}/withdraw")
    r = await b.post(f"{API}/producer-applications", json=application())
    assert r.status_code == 429


async def test_only_editors_review_applications(stack: Stack) -> None:
    await seed()
    applicant = await stack.signup()
    app_id = (await applicant.post(f"{API}/producer-applications", json=application())).json()["id"]
    for who in (applicant, await staff(stack, "mod@example.com", "moderator")):
        assert (await who.get(f"{S}/applications")).status_code == 403
        assert (await who.post(f"{S}/applications/{app_id}/approve")).status_code == 403
    assert (await (await stack.browser()).get(f"{S}/applications")).status_code == 401


async def test_approval_makes_a_creator_and_tells_them(stack: Stack) -> None:
    await seed()
    editor = await staff(stack, "ed@example.com", "editor")
    applicant = await stack.signup()
    app_id = (await applicant.post(f"{API}/producer-applications", json=application())).json()["id"]
    queue = (await editor.get(f"{S}/applications")).json()
    assert queue["pending"] == 1
    [item] = queue["items"]
    assert item["id"] == app_id
    assert item["account_email"] == "ada@example.com"
    assert item["earlier"] == 0
    # A creator account can't open the Studio yet.
    assert (await applicant.get(f"{S}/titles")).status_code == 403
    r = await editor.post(f"{S}/applications/{app_id}/approve")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "approved"
    assert (await editor.post(f"{S}/applications/{app_id}/approve")).status_code == 409
    assert (await applicant.get(f"{S}/titles")).status_code == 200
    me = (await applicant.get(f"{API}/producer-applications/me")).json()
    assert me["is_creator"] is True
    assert me["can_apply"] is False
    r = await applicant.post(f"{API}/producer-applications", json=application())
    assert r.json()["error"]["code"] == "ALREADY_CREATOR"
    notices = (await applicant.get(f"{API}/notifications")).json()["items"]
    assert [n["kind"] for n in notices] == ["producer_approved"]
    # Not urgent, so it waits for the daily digest (D-143) instead of an email of its own.
    sent = [p["template"] for p, _q in stack.outbox]
    assert "producer_approved" not in sent
    digest = await rows("SELECT category FROM email_digest_items")
    assert [c for (c,) in digest] == ["studio"]
    audit = await rows("SELECT action FROM audit_logs WHERE action LIKE 'producer.%'")
    assert sorted(a for (a,) in audit) == ["producer.applied", "producer.approved"]


async def test_a_decline_needs_a_reason_and_the_applicant_can_try_again(stack: Stack) -> None:
    await seed()
    editor = await staff(stack, "ed@example.com", "editor")
    applicant = await stack.signup()
    app_id = (await applicant.post(f"{API}/producer-applications", json=application())).json()["id"]
    r = await editor.post(f"{S}/applications/{app_id}/decline", json={"reason": " "})
    assert r.status_code == 422
    r = await editor.post(
        f"{S}/applications/{app_id}/decline",
        json={"reason": "We need proof you hold the rights."},
    )
    assert r.status_code == 200
    me = (await applicant.get(f"{API}/producer-applications/me")).json()
    assert me["application"]["status"] == "declined"
    assert me["application"]["decline_reason"] == "We need proof you hold the rights."
    assert me["can_apply"] is True
    assert (await applicant.get(f"{S}/titles")).status_code == 403
    notices = (await applicant.get(f"{API}/notifications")).json()["items"]
    assert [n["kind"] for n in notices] == ["producer_declined"]
    again = await applicant.post(f"{API}/producer-applications", json=application())
    assert again.status_code == 201
    queue = (await editor.get(f"{S}/applications")).json()
    assert [i["earlier"] for i in queue["items"]] == [1]
    done = (await editor.get(f"{S}/applications?status=declined")).json()
    assert [i["id"] for i in done["items"]] == [app_id]


# ---- The online licence -------------------------------------------------------------------


async def test_the_agreement_text_is_public_and_marked_as_a_placeholder(stack: Stack) -> None:
    r = await (await stack.browser()).get(f"{API}/producer-agreement")
    assert r.status_code == 200
    body = r.json()
    assert body["placeholder"] is True
    assert "to be replaced by the lawyer's version" in body["notice"]
    assert body["version"] == agreement.CURRENT.version
    assert "non-exclusive" in body["body"].lower()


async def creator_with_title(stack: Stack, email: str = "maker@example.com") -> tuple[Browser, str]:
    await seed()
    b = await stack.signup(email, "Maker")
    await grant(email, "creator")
    return b, (await new_title(b))["id"]


async def test_accepting_records_the_exact_text_and_fills_the_licence(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    url = f"{S}/titles/{title_id}/agreement"
    before = (await creator.get(url)).json()
    assert before["status"] == "none"
    assert before["required"] is True
    assert (await creator.get(f"{S}/titles/{title_id}")).json()["agreement"] == "none"
    r = await creator.post(
        url,
        json=acceptance(
            territory_mode="countries",
            territories=["NG", "GH"],
            music_basis="mixed",
            music_tracks=[{"title": "Ọjà Ọba", "rights_holder": "Lagos Sounds Ltd"}],
            minors=True,
            guardian_consent=True,
        ),
        headers={"user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/130"},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["status"] == "current"
    assert out["acceptance"]["signer_name"] == "Ada Okafor"
    [row] = await rows(
        "SELECT text, text_sha256, placeholder, ip, music_tracks, territories "
        "FROM licence_acceptances WHERE title_id = :t",
        t=title_id,
    )
    assert hashlib.sha256(row.text.encode()).hexdigest() == row.text_sha256
    assert agreement.PLACEHOLDER_NOTICE in row.text
    assert "Ada Films Ltd" in row.text and "Lagos Sounds Ltd" in row.text
    assert row.placeholder is True
    assert row.ip == "203.0.113.7"
    assert sorted(row.territories) == ["GH", "NG"]
    studio = (await creator.get(f"{S}/titles/{title_id}")).json()
    assert studio["agreement"] == "current"
    assert studio["rights"]["licence_type"] == "direct_non_exclusive"
    assert studio["rights"]["owner"] == "Ada Films Ltd"
    assert studio["rights"]["territory_mode"] == "allow"
    assert sorted(studio["rights"]["territories"]) == ["GH", "NG"]
    assert studio["rights"]["downloads"] is True
    assert studio["rights"]["clips"] is False
    audit = await rows("SELECT action FROM audit_logs WHERE action = 'licence.accepted'")
    assert len(audit) == 1


async def test_a_new_acceptance_supersedes_the_last_one(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    url = f"{S}/titles/{title_id}/agreement"
    assert (await creator.post(url, json=acceptance())).status_code == 200
    assert (await creator.post(url, json=acceptance(term_years=5))).status_code == 200
    kept = await rows(
        "SELECT term_years, superseded_at IS NULL AS current FROM licence_acceptances "
        "ORDER BY accepted_at"
    )
    assert [(r.term_years, r.current) for r in kept] == [(3, False), (5, True)]
    studio = (await creator.get(f"{S}/titles/{title_id}")).json()
    assert studio["rights"]["territory_mode"] == "deny"
    assert studio["rights"]["territories"] == []


async def test_declarations_are_required(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    url = f"{S}/titles/{title_id}/agreement"
    for bad in (
        acceptance(cast_consent=False),
        acceptance(minors=True, guardian_consent=False),
        acceptance(music_basis="licensed", music_tracks=[]),
        acceptance(music_confirmed=False),
        acceptance(authorised=False),
        acceptance(territory_mode="countries", territories=[]),
        acceptance(term_years=0),
    ):
        r = await creator.post(url, json=bad)
        assert r.status_code == 422, bad
    r = await creator.post(url, json=acceptance(agreement_version="placeholder-2000-01"))
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "AGREEMENT_CHANGED"
    assert await rows("SELECT id FROM licence_acceptances") == []


async def test_only_the_submitting_producer_accepts(stack: Stack) -> None:
    _creator, title_id = await creator_with_title(stack)
    other = await stack.signup("other@example.com", "Other")
    await grant("other@example.com", "creator")
    url = f"{S}/titles/{title_id}/agreement"
    assert (await other.post(url, json=acceptance())).status_code == 404
    assert (await other.get(url)).status_code == 404
    editor = await staff(stack, "ed@example.com", "editor")
    assert (await editor.get(url)).json()["status"] == "none"
    r = await editor.post(url, json=acceptance())
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"
    viewer = await stack.signup("viewer@example.com", "Viewer")
    assert (await viewer.post(url, json=acceptance())).status_code == 403


async def test_review_needs_a_current_acceptance(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    status = f"{S}/titles/{title_id}/status"
    r = await creator.post(status, json={"status": "in_review"})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "AGREEMENT_REQUIRED"
    await creator.post(f"{S}/titles/{title_id}/agreement", json=acceptance())
    # An acceptance of an older text no longer counts.
    await sql("UPDATE licence_acceptances SET agreement_version = 'placeholder-2000-01'")
    assert (await creator.get(f"{S}/titles/{title_id}")).json()["agreement"] == "outdated"
    r = await creator.post(status, json={"status": "in_review"})
    assert r.json()["error"]["code"] == "AGREEMENT_REQUIRED"
    await creator.post(f"{S}/titles/{title_id}/agreement", json=acceptance())
    r = await creator.post(status, json={"status": "in_review"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_review"


async def test_titles_editors_make_need_no_online_acceptance(stack: Stack) -> None:
    await seed()
    editor = await staff(stack, "ed@example.com", "editor")
    title_id = (await new_title(editor))["id"]
    agreement_out = (await editor.get(f"{S}/titles/{title_id}/agreement")).json()
    assert agreement_out["required"] is False
    r = await editor.post(f"{S}/titles/{title_id}/status", json={"status": "in_review"})
    assert r.status_code == 200, r.text


async def test_the_default_revenue_share_is_in_the_schedule_and_recorded(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    url = f"{S}/titles/{title_id}/agreement"
    shown = (await creator.get(url)).json()["terms"]
    assert shown == {"share_pct": 60, "effective_from": None, "default": True, "can_edit": False}
    r = await creator.post(url, json=acceptance())
    assert r.status_code == 200, r.text
    today = datetime.now(UTC).date().isoformat()
    accepted = r.json()["acceptance"]
    assert accepted["revenue_share_pct"] == 60
    assert accepted["revenue_effective_from"] == today
    assert "- Revenue share: 60% of the net revenue attributed to the Work" in accepted["text"]
    assert f"- Effective date: {today}" in accepted["text"]
    assert "pays the Licensor the Revenue share in the Schedule" in accepted["text"]
    [row] = await rows("SELECT revenue_share_bp, revenue_effective_from FROM licence_acceptances")
    assert (row.revenue_share_bp, row.revenue_effective_from.isoformat()) == (6000, today)


async def test_editors_set_the_terms_before_the_producer_accepts(stack: Stack) -> None:
    creator, title_id = await creator_with_title(stack)
    editor = await staff(stack, "ed@example.com", "editor")
    url = f"{S}/titles/{title_id}/agreement"
    terms = f"{url}/terms"
    assert (await editor.get(url)).json()["terms"]["can_edit"] is True
    # Creators can't set their own share; a share needs at most two decimal places.
    assert (await creator.put(terms, json={"share_pct": 90})).status_code == 403
    assert (await editor.put(terms, json={"share_pct": 62.555})).status_code == 422
    assert (await editor.put(terms, json={"share_pct": 101})).status_code == 422
    later = (date.today() + timedelta(days=30)).isoformat()
    r = await editor.put(terms, json={"share_pct": 62.5, "effective_from": later})
    assert r.status_code == 200, r.text
    assert r.json()["terms"] == {
        "share_pct": 62.5,
        "effective_from": later,
        "default": False,
        "can_edit": True,
    }
    # The producer must accept what they were shown: the old default is refused.
    r = await creator.post(url, json=acceptance())
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "AGREEMENT_CHANGED"
    r = await creator.post(url, json=acceptance(revenue_share_pct=62.5, effective_from=later))
    assert r.status_code == 200, r.text
    accepted = r.json()["acceptance"]
    assert (accepted["revenue_share_pct"], accepted["revenue_effective_from"]) == (62.5, later)
    assert "- Revenue share: 62.5% of the net revenue" in accepted["text"]
    assert f"- Effective date: {later}" in accepted["text"]
    audit = await rows("SELECT details FROM audit_logs WHERE action = 'licence.terms_set'")
    assert audit[0].details["share_bp"] == 6250 and audit[0].details["was_share_bp"] == 6000
    # New terms after the acceptance make it outdated, and review waits for a new one.
    assert (await editor.put(terms, json={"share_pct": 55})).status_code == 200
    assert (await creator.get(url)).json()["status"] == "outdated"
    r = await creator.post(f"{S}/titles/{title_id}/status", json={"status": "in_review"})
    assert r.json()["error"]["code"] == "AGREEMENT_REQUIRED"
    assert "revenue terms" in r.json()["error"]["message"]
    assert (await creator.post(url, json=acceptance(revenue_share_pct=55))).status_code == 200
    r = await creator.post(f"{S}/titles/{title_id}/status", json={"status": "in_review"})
    assert r.status_code == 200, r.text


async def test_an_effective_date_already_past_starts_on_the_day_of_acceptance(
    stack: Stack,
) -> None:
    creator, title_id = await creator_with_title(stack)
    editor = await staff(stack, "ed@example.com", "editor")
    url = f"{S}/titles/{title_id}/agreement"
    past = (date.today() - timedelta(days=3)).isoformat()
    await editor.put(f"{url}/terms", json={"share_pct": 60, "effective_from": past})
    r = await creator.post(url, json=acceptance(effective_from=past))
    assert r.status_code == 200, r.text
    today = datetime.now(UTC).date().isoformat()
    assert r.json()["acceptance"]["revenue_effective_from"] == today
    assert r.json()["status"] == "current"


async def test_terms_are_only_for_producer_titles_not_yet_out(stack: Stack) -> None:
    await seed()
    editor = await staff(stack, "ed@example.com", "editor")
    own = (await new_title(editor))["id"]
    r = await editor.put(f"{S}/titles/{own}/agreement/terms", json={"share_pct": 50})
    assert r.status_code == 409
    creator, title_id = await creator_with_title(stack, "maker2@example.com")
    await sql("UPDATE titles SET status = 'published' WHERE id = :t", t=title_id)
    r = await editor.put(f"{S}/titles/{title_id}/agreement/terms", json={"share_pct": 50})
    assert r.status_code == 409
    assert (await editor.get(f"{S}/titles/{title_id}/agreement")).json()["terms"][
        "can_edit"
    ] is False
    del creator


def test_the_earlier_placeholder_is_kept_for_its_acceptances() -> None:
    assert "placeholder-2026-12" in agreement.VERSIONS
    assert agreement.CURRENT.version == "placeholder-2026-12b"
    assert "set out separately" not in agreement.CURRENT.body
    assert agreement.percent(6000) == "60%" and agreement.percent(6250) == "62.5%"
