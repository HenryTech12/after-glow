"""Studio catalogue (Increment 5): roles, metadata, rights and licences, the publish gate,
scheduling, collections, licences ending soon, audit and cache invalidation."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.redis import create_redis
from app.modules.catalogue.schedule import tick
from tests.conftest import (
    TEST_DATABASE_URL,
    TEST_REDIS_URL,
    Browser,
    Stack,
    grant,
    make_settings,
    sql,
)
from tests.test_catalogue_api import seed
from tests.test_studio_mfa_api import enable_mfa

API = "/api/v1"
S = f"{API}/studio"
OKADA = "ttl_05gmhx8"


async def staff(stack: Stack, email: str, role: str) -> Browser:
    """A signed-in staff member with a fresh two-step check (staff roles need one)."""
    b = await stack.signup(email, role.title())
    await grant(email, role)
    await enable_mfa(b)
    return b


@pytest.fixture
async def editor(stack: Stack) -> Browser:
    await seed()
    return await staff(stack, "ed@example.com", "editor")


def rights(**changes: Any) -> dict[str, Any]:
    at = datetime.now(UTC)
    body: dict[str, Any] = {
        "licence_type": "direct_exclusive",
        "licence_source": "Uploaded by the film-maker with a signed release",
        "licence_proof_url": "https://example.org/release.pdf",
        "owner": "Ada Films",
        "starts_at": (at - timedelta(days=1)).isoformat(),
        "ends_at": (at + timedelta(days=365)).isoformat(),
        "territory_mode": "deny",
        "territories": [],
        "tier": "free",
        "drm_required": False,
        "downloads": True,
        "clips": True,
        "live_commentary": False,
        "guest_playback": True,
        "translation": True,
        "age_ratings": [],
    }
    body.update(changes)
    return body


async def new_title(b: Browser, name: str = "Ọmọ Ìyá Mi") -> dict[str, Any]:
    r = await b.post(f"{S}/titles", json={"title": name})
    assert r.status_code == 201, r.text
    return dict(r.json())


async def test_studio_needs_a_role(stack: Stack) -> None:
    await seed()
    b = await stack.signup()
    for method, path in (("GET", "/titles"), ("POST", "/titles"), ("GET", "/collections")):
        r = await b.request(method, f"{S}{path}", json={"title": "x"})
        assert r.status_code == 403, path
    guest = await stack.browser()
    assert (await guest.get(f"{S}/titles")).status_code == 401


async def test_editor_creates_edits_and_publishes_a_title(editor: Browser) -> None:
    t = await new_title(editor)
    assert t["status"] == "draft"
    assert t["slug"] == "omo-iya-mi"
    assert "Licence type" in t["publish_blockers"]
    r = await editor.patch(
        f"{S}/titles/{t['id']}",
        json={
            "synopsis": "Three sisters keep their mother's shop open through one hard year.",
            "genres": ["drama"],
            "original_language": "yo",
            "audio_languages": ["yo"],
            "subtitle_languages": ["en", "yo"],
            "age_rating": "10+",
            "runtime_min": 104,
            "markers": {"intro": [0, 40], "recap": None, "credits_start": 6000},
            "cast": [{"name": "Adébáyọ̀ Ṣàngó", "role": "Bàbá"}],
            "crew": [{"name": "Ngozi Eze", "role": "Director"}],
        },
    )
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["genres"] == ["drama"]
    assert t["cast"] == [{"name": "Adébáyọ̀ Ṣàngó", "role": "Bàbá"}]
    assert t["markers"]["intro"] == [0, 40]
    # No licence record yet: publishing is refused with what is missing.
    r = await editor.post(f"{S}/titles/{t['id']}/status", json={"status": "published"})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "RIGHTS_INVALID"
    assert set(r.json()["error"]["details"]["missing"]) >= {"Licence type", "Proof of licence"}
    r = await editor.put(f"{S}/titles/{t['id']}/rights", json=rights())
    assert r.status_code == 200, r.text
    assert r.json()["publish_blockers"] == [
        "Processed video (upload it and wait for the H.264 ladder)"
    ]
    r = await editor.post(f"{S}/titles/{t['id']}/status", json={"status": "published"})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VIDEO_NOT_READY"
    # Video processing arrives in Increment 7; mark it ready directly here.
    await sql("UPDATE titles SET video_ready_at = now() WHERE id = :t", t=t["id"])
    r = await editor.post(f"{S}/titles/{t['id']}/status", json={"status": "published"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "published"
    r = await editor.post(f"{S}/titles/{t['id']}/status", json={"status": "published"})
    assert r.json()["error"]["code"] == "STATUS_CONFLICT"
    # Viewers find it straight away (the change cleared the cache), with or without accents.
    hits = (await editor.get(f"{API}/search", params={"q": "omo iya"})).json()["items"]
    assert hits[0]["title"]["id"] == t["id"]
    detail = (await editor.get(f"{API}/titles/omo-iya-mi")).json()
    assert detail["age_rating"] == "10+"
    assert detail["availability"]["regions"] == "Available worldwide"


async def test_rights_validation(editor: Browser) -> None:
    t = await new_title(editor, "Ụlọ Nne m")
    url = f"{S}/titles/{t['id']}/rights"
    at = datetime.now(UTC)
    bad = [
        rights(licence_type="all_rights_reserved"),
        # D-088: no public-domain or Creative Commons titles; direct licences only.
        rights(licence_type="public_domain"),
        rights(licence_type="cc_by"),
        rights(licence_type="owner_permission"),
        rights(licence_proof_url="ftp://nope"),
        rights(starts_at=at.isoformat(), ends_at=(at - timedelta(days=1)).isoformat()),
        rights(territories=["Nigeria"]),
        rights(age_ratings=[{"territory": "NG", "label": "PG", "min_age": 40}]),
        rights(
            age_ratings=[
                {"territory": "NG", "label": "PG", "min_age": 7},
                {"territory": "ng", "label": "12", "min_age": 12},
            ]
        ),
    ]
    for body in bad:
        r = await editor.put(url, json=body)
        assert r.status_code == 422, body
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    r = await editor.put(
        url,
        json=rights(
            territory_mode="allow",
            territories=["ng", "GH", "NG"],
            drm_required=True,
            age_ratings=[{"territory": "GH", "label": "PG", "min_age": 7}],
        ),
    )
    assert r.status_code == 200
    saved = r.json()["rights"]
    assert saved["territories"] == ["GH", "NG"]
    assert saved["drm_required"] is True
    assert saved["age_ratings"] == [{"territory": "GH", "label": "PG", "min_age": 7}]
    # An allow list with no territories cannot publish.
    r = await editor.put(url, json=rights(territory_mode="allow", territories=[]))
    assert "At least one allowed territory" in r.json()["publish_blockers"]


async def test_drm_titles_never_offer_downloads(editor: Browser) -> None:
    r = await editor.put(f"{S}/titles/{OKADA}/rights", json=rights(drm_required=True))
    assert r.status_code == 200
    detail = (await editor.get(f"{API}/titles/{OKADA}")).json()
    assert detail["availability"]["drm_required"] is True
    assert detail["downloads_allowed"] is False


async def test_rights_changes_apply_to_viewers_at_once(editor: Browser, stack: Stack) -> None:
    viewer = await stack.browser()
    assert (await viewer.get(f"{API}/titles/{OKADA}")).status_code == 200
    r = await editor.put(
        f"{S}/titles/{OKADA}/rights", json=rights(territory_mode="allow", territories=["GH"])
    )
    assert r.status_code == 200
    r = await viewer.get(f"{API}/titles/{OKADA}")
    assert r.json()["error"]["code"] == "TITLE_NOT_AVAILABLE_IN_REGION"
    at = datetime.now(UTC)
    r = await editor.put(
        f"{S}/titles/{OKADA}/rights",
        json=rights(
            starts_at=(at - timedelta(days=10)).isoformat(),
            ends_at=(at - timedelta(days=1)).isoformat(),
        ),
    )
    assert r.status_code == 200
    assert "A licence that has not ended" in r.json()["publish_blockers"]
    assert (await viewer.get(f"{API}/titles/{OKADA}")).status_code == 404


async def test_creators_submit_only_their_own_titles(editor: Browser, stack: Stack) -> None:
    from tests.test_onboarding_api import acceptance

    creator = await staff(stack, "maker@example.com", "creator")
    other = await staff(stack, "other@example.com", "creator")
    mine = await new_title(creator, "Ɗan Ƙauye")
    assert mine["submitted_by"] is not None
    # Creators see only their submissions; never the published catalogue.
    listed = (await creator.get(f"{S}/titles")).json()["items"]
    assert [t["id"] for t in listed] == [mine["id"]]
    assert (await other.get(f"{S}/titles/{mine['id']}")).status_code == 404
    assert (await other.patch(f"{S}/titles/{mine['id']}", json={"year": 2020})).status_code == 404
    assert (await creator.patch(f"{S}/titles/{OKADA}", json={"year": 2020})).status_code == 404
    # Creators cannot touch rights, publish or arrange the home page.
    r = await creator.put(f"{S}/titles/{mine['id']}/rights", json=rights())
    assert r.status_code == 403
    r = await creator.post(f"{S}/titles/{mine['id']}/status", json={"status": "published"})
    assert r.json()["error"]["code"] == "STUDIO_FORBIDDEN"
    assert (await creator.get(f"{S}/collections")).status_code == 403
    # Review: send, withdraw, send again; the editor returns it with a note.
    url = f"{S}/titles/{mine['id']}/status"
    # A producer's title goes to review only with the online licence accepted (D-102).
    assert (await creator.post(url, json={"status": "in_review"})).status_code == 422
    r = await creator.post(f"{S}/titles/{mine['id']}/agreement", json=acceptance())
    assert r.status_code == 200, r.text
    assert (await creator.post(url, json={"status": "in_review"})).json()["status"] == "in_review"
    assert (await creator.post(url, json={"status": "draft"})).json()["status"] == "draft"
    await creator.post(url, json={"status": "in_review"})
    r = await editor.post(url, json={"status": "draft", "note": "Add the release form."})
    assert r.json()["review_note"] == "Add the release form."
    # Once published, the creator can no longer edit or delete it.
    await editor.put(f"{S}/titles/{mine['id']}/rights", json=rights())
    await sql("UPDATE titles SET video_ready_at = now() WHERE id = :t", t=mine["id"])
    assert (await editor.post(url, json={"status": "published"})).status_code == 200
    assert (await creator.patch(f"{S}/titles/{mine['id']}", json={"year": 2020})).status_code == 403
    assert (await creator.delete(f"{S}/titles/{mine['id']}")).status_code == 409


async def test_moderators_read_but_cannot_change(editor: Browser, stack: Stack) -> None:
    mod = await staff(stack, "mod@example.com", "moderator")
    assert (await mod.get(f"{S}/titles/{OKADA}")).status_code == 200
    assert (await mod.patch(f"{S}/titles/{OKADA}", json={"year": 2020})).status_code == 403
    assert (await mod.post(f"{S}/titles", json={"title": "Nope"})).status_code == 403


async def test_metadata_validation(editor: Browser) -> None:
    url = f"{S}/titles/{OKADA}"
    for body in (
        {"year": 1800},
        {"runtime_min": 0},
        {"age_rating": "PG-13"},
        {"genres": ["not-a-genre"]},
        {"subtitle_languages": ["zz"]},
        {"country": "ZZ"},
        {"markers": {"intro": [50, 10]}},
        {"markers": {"intro": [0, 999999]}},
        {"seasons": [{"number": 1, "episodes": []}]},
        {"cast": [{"name": " ", "role": "Lead"}]},
        {"synopsis": "x" * 1001},
        {"artwork": {"key": "Bad Key!"}},
    ):
        r = await editor.patch(url, json=body)
        assert r.status_code == 422, body
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_series_seasons_keep_episode_ids(editor: Browser) -> None:
    t = (await editor.post(f"{S}/titles", json={"title": "Eko Rain", "kind": "series"})).json()
    assert t["seasons"] == [{"number": 1, "episodes": []}]
    r = await editor.patch(
        f"{S}/titles/{t['id']}",
        json={
            "seasons": [
                {
                    "number": 1,
                    "episodes": [
                        {"number": 1, "title": "Ọjọ́ Kìíní", "runtime_min": 42},
                        {"number": 2, "title": "Market", "runtime_min": 40},
                    ],
                }
            ]
        },
    )
    assert r.status_code == 200, r.text
    first = r.json()["seasons"][0]["episodes"][0]["id"]
    seasons = r.json()["seasons"]
    seasons[0]["episodes"][1]["title"] = "Market Day"
    seasons.append({"number": 2, "episodes": [{"number": 1, "title": "Back", "runtime_min": 41}]})
    r = await editor.patch(f"{S}/titles/{t['id']}", json={"seasons": seasons})
    assert r.json()["seasons"][0]["episodes"][0]["id"] == first
    assert r.json()["seasons"][0]["episodes"][1]["title"] == "Market Day"
    assert len(r.json()["seasons"]) == 2
    r = await editor.patch(f"{S}/titles/{t['id']}", json={"seasons": [seasons[0], seasons[0]]})
    assert r.status_code == 422


async def test_scheduled_titles_publish_on_time(editor: Browser, stack: Stack) -> None:
    t = await new_title(editor, "Harmattan Morning")
    await editor.put(f"{S}/titles/{t['id']}/rights", json=rights())
    await sql("UPDATE titles SET video_ready_at = now() WHERE id = :t", t=t["id"])
    url = f"{S}/titles/{t['id']}/status"
    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    r = await editor.post(url, json={"status": "scheduled", "publish_at": past})
    assert r.status_code == 422
    soon = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    r = await editor.post(url, json={"status": "scheduled", "publish_at": soon})
    assert r.json()["status"] == "scheduled"
    viewer = await stack.browser()
    assert (await viewer.get(f"{API}/titles/{t['id']}")).status_code == 404
    # The hour passes.
    await sql("UPDATE titles SET publish_at = now() - interval '1 second' WHERE id = :t", t=t["id"])
    assert (await viewer.get(f"{API}/titles/{t['id']}")).status_code == 200
    engine = create_async_engine(TEST_DATABASE_URL)
    redis = create_redis(make_settings())
    assert await tick(async_sessionmaker(engine, expire_on_commit=False), redis) == {
        "published": 1,
        "episodes": 0,
    }
    await redis.aclose()
    await engine.dispose()
    assert (await editor.get(f"{S}/titles/{t['id']}")).json()["status"] == "published"


async def test_delete_only_unpublished_titles(editor: Browser) -> None:
    assert (await editor.delete(f"{S}/titles/{OKADA}")).status_code == 409
    t = await new_title(editor, "Short Lived")
    assert (await editor.delete(f"{S}/titles/{t['id']}")).status_code == 204
    assert (await editor.get(f"{S}/titles/{t['id']}")).status_code == 404


async def test_licences_ending_within_30_days(editor: Browser, stack: Stack) -> None:
    at = datetime.now(UTC)
    await editor.put(
        f"{S}/titles/{OKADA}/rights",
        json=rights(ends_at=(at + timedelta(days=12, hours=1)).isoformat()),
    )
    items = (await editor.get(f"{S}/licences/expiring")).json()["items"]
    assert [(i["title_id"], i["days_left"]) for i in items] == [(OKADA, 12)]
    assert (await editor.get(f"{S}/licences/expiring", params={"days": 5})).json()["items"] == []
    creator = await staff(stack, "maker@example.com", "creator")
    assert (await creator.get(f"{S}/licences/expiring")).json()["items"] == []


async def test_collections_edit_and_move(editor: Browser, stack: Stack) -> None:
    cols = (await editor.get(f"{S}/collections")).json()["items"]
    hero, first_row, second_row = cols[0], cols[1], cols[2]
    assert hero["kind"] == "hero"
    r = await editor.patch(f"{S}/collections/{hero['id']}", json={"title_ids": []})
    assert r.status_code == 422
    draft = await new_title(editor, "Not Yet")
    r = await editor.patch(f"{S}/collections/{first_row['id']}", json={"title_ids": [draft["id"]]})
    assert r.json()["error"]["message"] == "Collections can hold only published titles."
    r = await editor.patch(
        f"{S}/collections/{hero['id']}", json={"title_ids": [OKADA, hero["title_ids"][0]]}
    )
    assert r.status_code == 200
    viewer = await stack.browser()
    feed = (await viewer.get(f"{API}/home")).json()
    assert feed["hero"][0]["title"]["id"] == OKADA
    r = await editor.post(f"{S}/collections/{second_row['id']}/move", json={"dir": "up"})
    assert [c["id"] for c in r.json()["items"]][:3] == [
        hero["id"],
        second_row["id"],
        first_row["id"],
    ]
    # The hero stays first.
    r = await editor.post(f"{S}/collections/{second_row['id']}/move", json={"dir": "up"})
    assert r.json()["items"][0]["id"] == hero["id"]
    feed = (await viewer.get(f"{API}/home")).json()
    assert feed["rows"][0]["slug"] == second_row["id"].removeprefix("col_")
    # A row scheduled to end in the past disappears from Home.
    past = datetime.now(UTC) - timedelta(days=1)
    r = await editor.patch(
        f"{S}/collections/{second_row['id']}",
        json={
            "starts_at": (past - timedelta(days=1)).isoformat(),
            "ends_at": past.isoformat(),
        },
    )
    assert r.status_code == 200
    feed = (await viewer.get(f"{API}/home")).json()
    assert second_row["id"].removeprefix("col_") not in [row["slug"] for row in feed["rows"]]


async def test_every_studio_change_is_audited_and_clears_the_cache(editor: Browser) -> None:
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    before = int(await redis.get("cat:gen") or 0)
    t = await new_title(editor, "Audit Trail")
    await editor.patch(f"{S}/titles/{t['id']}", json={"year": 2024})
    await editor.put(f"{S}/titles/{t['id']}/rights", json=rights())
    await editor.delete(f"{S}/titles/{t['id']}")
    assert int(await redis.get("cat:gen") or 0) == before + 4
    await redis.aclose()
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.connect() as conn:
        actions = set(
            (
                await conn.execute(
                    text("SELECT action FROM audit_logs WHERE target_id = :t"), {"t": t["id"]}
                )
            ).scalars()
        )
    await engine.dispose()
    for action in ("title.created", "title.edited", "title.rights_edited", "title.deleted"):
        assert action in actions
