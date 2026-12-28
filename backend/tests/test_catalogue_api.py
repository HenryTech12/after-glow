"""Catalogue reads on Postgres (Increment 5): the mock's contract, the availability rule (licence
window, territory, age ceiling per territory), accent- and typo-tolerant search, and the cache.

Every rule has an allow case and a deny case."""

import asyncio
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.seed import load_seed, seed_data
from tests.conftest import TEST_DATABASE_URL, TEST_REDIS_URL, Browser, Stack, make_settings, sql

API = "/api/v1"
OKADA = "ttl_05gmhx8"  # okada-kings: 16+, worldwide
SEED = seed_data()
REGIONAL = next(t for t in SEED["titles"] if t["territories"])  # Africa and Europe only


@pytest.fixture
def settings() -> Settings:
    return make_settings(country_header="cf-ipcountry")


async def seed() -> None:
    engine = create_async_engine(TEST_DATABASE_URL)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        await load_seed(db)
        await db.commit()
    await engine.dispose()


@pytest.fixture
async def cat(stack: Stack) -> Stack:
    await seed()
    return stack


async def get(b: Browser, path: str, country: str | None = None, **params: Any) -> Any:
    headers = {"cf-ipcountry": country} if country else {}
    return await b.get(f"{API}{path}", params=params, headers=headers)


async def all_ids(b: Browser, country: str | None = None, **params: Any) -> list[str]:
    ids: list[str] = []
    cursor = None
    while True:
        extra: dict[str, str] = {"cursor": cursor} if cursor else {}
        r = await get(b, "/titles", country, limit=7, **params, **extra)
        assert r.status_code == 200, r.text
        body = r.json()
        ids += [t["id"] for t in body["items"]]
        cursor = body["next_cursor"]
        if not cursor:
            return ids


# ---- Contract ------------------------------------------------------------------------------


async def test_home_feed_matches_the_contract(cat: Stack) -> None:
    b = await cat.browser()
    r = await get(b, "/home")
    assert r.status_code == 200
    feed = r.json()
    assert [h["title"]["id"] for h in feed["hero"]] == [h["id"] for h in SEED["hero"]]
    assert feed["hero"][0]["badge"] == SEED["hero"][0]["badge"]
    # No live presence or Circles yet (Increments 9): honest zeros and empty lists.
    assert all(h["watching_now"] == 0 for h in feed["hero"])
    assert feed["moments"] == []
    assert feed["top10"]["country"] == "NG"
    assert feed["top10"]["country_name"] == "Nigeria"
    assert [i["rank"] for i in feed["top10"]["items"]] == list(range(1, 11))
    assert [r["slug"] for r in feed["rows"]] == [r["slug"] for r in SEED["rows"]]
    summary = feed["rows"][0]["items"][0]
    assert set(summary) >= {
        "id",
        "slug",
        "title",
        "kind",
        "year",
        "runtime_min",
        "seasons_count",
        "age_rating",
        "rating",
        "rating_count",
        "genres",
        "country",
        "original_language",
        "audio_languages",
        "subtitle_languages",
        "auto_translate",
        "moods",
        "synopsis",
        "quality",
        "is_new",
        "guest_playback_allowed",
        "downloads_allowed",
        "clips_allowed",
        "artwork",
    }
    assert r.headers["cache-control"] == "private, no-store"


async def test_title_detail_by_slug_and_id(cat: Stack) -> None:
    b = await cat.browser()
    by_slug = (await get(b, "/titles/okada-kings")).json()
    by_id = (await get(b, f"/titles/{OKADA}")).json()
    assert by_slug == by_id
    assert by_slug["cast"][0]["person"]["slug"]
    assert by_slug["trailer"]["sources"][0]["codec"] == "h264"
    assert by_slug["availability"] == {
        "regions": "Available worldwide",
        "downloads": by_slug["downloads_allowed"],
        "clips": by_slug["clips_allowed"],
        "drm_required": False,
    }
    assert by_slug["reaction_heat"] == []
    series = next(t for t in SEED["titles"] if t["kind"] == "series")
    detail = (await get(b, f"/titles/{series['slug']}")).json()
    assert detail["seasons_count"] == len(series["seasons"])
    assert detail["seasons"][0]["episodes"][0]["id"] == series["seasons"][0]["episodes"][0]["id"]
    r = await get(b, "/titles/no-such-title")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "TITLE_NOT_FOUND"


async def test_filters_sorts_and_cursor_pages(cat: Stack) -> None:
    b = await cat.browser()
    everything = await all_ids(b)
    assert len(everything) == len(set(everything))
    assert set(everything) == {t["id"] for t in SEED["titles"] if not t["territories"]} | {
        t["id"] for t in SEED["titles"] if t["territories"] and "NG" in t["territories"]
    }
    by_pop = sorted(
        (t for t in SEED["titles"] if t["id"] in set(everything)),
        key=lambda t: (-t["popularity"], t["id"]),
    )
    assert everything == [t["id"] for t in by_pop]
    series = await all_ids(b, kind="series")
    assert series and all(t["kind"] == "series" for t in SEED["titles"] if t["id"] in set(series))
    comedy = await all_ids(b, genre="comedy")
    assert set(comedy) == {t["id"] for t in SEED["titles"] if "comedy" in t["genres"]}
    yoruba_subs = await all_ids(b, subtitles="yo")
    assert set(yoruba_subs) == {t["id"] for t in SEED["titles"] if "yo" in t["subtitle_languages"]}
    recent = await all_ids(b, year_from=2025, max_runtime=100, min_rating=4)
    assert recent and all(
        t["year"] >= 2025 and t["runtime_min"] <= 100 and t["rating"] >= 4
        for t in SEED["titles"]
        if t["id"] in set(recent)
    )
    newest = await all_ids(b, sort="newest")
    years = [next(t["year"] for t in SEED["titles"] if t["id"] == i) for i in newest]
    assert years == sorted(years, reverse=True)
    titles = await all_ids(b, sort="title")
    names = [next(t["title"].lower() for t in SEED["titles"] if t["id"] == i) for i in titles]
    assert names == sorted(names)
    ordered = (await get(b, "/titles", ids=f"okada-kings,{SEED['hero'][1]['id']}")).json()
    assert [t["id"] for t in ordered["items"]] == [OKADA, SEED["hero"][1]["id"]]


async def test_bad_parameters_are_rejected(cat: Stack) -> None:
    b = await cat.browser()
    for params in ({"limit": 0}, {"limit": 51}, {"kind": "film"}, {"min_rating": 6}):
        r = await get(b, "/titles", **params)
        assert r.status_code == 422, params
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"
    for cursor in ("zzz", "WzFd", "W1siYSJdXQ"):
        r = await get(b, "/titles", cursor=cursor)
        assert r.status_code == 400, cursor
        assert r.json()["error"]["code"] == "INVALID_CURSOR"


async def test_facets_similar_and_people(cat: Stack) -> None:
    b = await cat.browser()
    facets = (await get(b, "/catalogue/facets")).json()
    assert {g["slug"] for g in facets["genres"]} <= {g for t in SEED["titles"] for g in t["genres"]}
    assert {"yo", "ig", "ha"} <= {lang["code"] for lang in facets["languages"]}
    assert facets["years"]["min"] <= facets["years"]["max"]
    similar = (await get(b, "/titles/okada-kings/similar")).json()["items"]
    assert similar and OKADA not in {t["id"] for t in similar}
    person = (await get(b, "/titles/okada-kings")).json()["cast"][0]["person"]
    theirs = (await get(b, f"/people/{person['slug']}/titles")).json()["items"]
    assert OKADA in {t["id"] for t in theirs}
    assert (await get(b, "/people/nobody-at-all/titles")).json()["items"] == []


# ---- Availability: licence window ------------------------------------------------------------


async def test_an_expired_licence_hides_the_title_everywhere(cat: Stack) -> None:
    b = await cat.browser()
    assert OKADA in await all_ids(b)
    await sql(
        "UPDATE licences SET ends_at = now() - interval '1 minute' WHERE title_id = :t", t=OKADA
    )
    await _flush_cache()
    assert OKADA not in await all_ids(b)
    assert (await get(b, f"/titles/{OKADA}")).status_code == 404
    hits = (await get(b, "/search", q="Okada Kings")).json()["items"]
    assert OKADA not in {h["title"]["id"] for h in hits if h["type"] == "title"}
    feed = (await get(b, "/home")).json()
    assert OKADA not in {h["title"]["id"] for h in feed["hero"]}
    assert OKADA not in {i["title"]["id"] for i in feed["top10"]["items"]}


async def test_a_licence_not_yet_started_hides_the_title(cat: Stack) -> None:
    b = await cat.browser()
    await sql(
        "UPDATE licences SET starts_at = now() + interval '1 day' WHERE title_id = :t", t=OKADA
    )
    await _flush_cache()
    assert OKADA not in await all_ids(b)
    assert (await get(b, f"/titles/{OKADA}")).status_code == 404


async def test_a_title_without_licence_proof_is_not_shown(cat: Stack) -> None:
    b = await cat.browser()
    await sql("UPDATE licences SET proof_url = '' WHERE title_id = :t", t=OKADA)
    await _flush_cache()
    assert OKADA not in await all_ids(b)
    assert (await get(b, f"/titles/{OKADA}")).status_code == 404


async def test_cached_answers_expire_at_the_licence_end(cat: Stack) -> None:
    """A cached list never outlives the next licence boundary."""
    b = await cat.browser()
    await sql(
        "UPDATE licences SET ends_at = now() + interval '5 seconds' WHERE title_id = :t", t=OKADA
    )
    await _flush_cache()
    await get(b, "/titles")
    redis = Redis.from_url(TEST_REDIS_URL, decode_responses=True)
    keys = [k async for k in redis.scan_iter("cat:*:titles:*") if not k.endswith(":lock")]
    assert keys
    assert 0 < await redis.ttl(keys[0]) <= 5
    await redis.aclose()


# ---- Availability: territory -----------------------------------------------------------------


async def test_territory_allow_list(cat: Stack) -> None:
    b = await cat.browser()
    assert "NG" in REGIONAL["territories"]
    assert REGIONAL["id"] in await all_ids(b, "NG")
    assert REGIONAL["id"] not in await all_ids(b, "US")
    r = await get(b, f"/titles/{REGIONAL['id']}", "US")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "TITLE_NOT_AVAILABLE_IN_REGION"
    assert (await get(b, f"/titles/{REGIONAL['id']}", "GB")).status_code == 200
    detail = (await get(b, f"/titles/{REGIONAL['id']}", "GB")).json()
    assert detail["availability"]["regions"].startswith("Available in ")
    hits = (await get(b, "/search", "US", q=REGIONAL["title"])).json()["items"]
    assert REGIONAL["id"] not in {h["title"]["id"] for h in hits if h["type"] == "title"}


async def test_territory_deny_list(cat: Stack) -> None:
    b = await cat.browser()
    await sql("INSERT INTO licence_territories VALUES (:t, 'KE')", t=OKADA)
    await _flush_cache()
    assert OKADA in await all_ids(b, "NG")
    assert OKADA not in await all_ids(b, "KE")
    assert (await get(b, f"/titles/{OKADA}", "KE")).json()["error"]["code"] == (
        "TITLE_NOT_AVAILABLE_IN_REGION"
    )
    detail = (await get(b, f"/titles/{OKADA}", "NG")).json()
    assert detail["availability"]["regions"] == "Available worldwide except Kenya"


async def test_unknown_country_headers_use_the_default_territory(cat: Stack) -> None:
    b = await cat.browser()
    for header in ("XX", "T1", "nigeria", ""):
        top = (await get(b, "/home", header or None)).json()["top10"]
        assert top["country"] == "NG", header


async def test_the_country_header_counts_only_when_configured(stack: Stack) -> None:
    """Without COUNTRY_HEADER the API ignores the header (a client could set it)."""
    from asgi_lifespan import LifespanManager
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    await seed()
    app = create_app(make_settings())
    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as http,
    ):
        r = await http.get(f"{API}/titles/{REGIONAL['id']}", headers={"cf-ipcountry": "US"})
        assert r.status_code == 200


# ---- Availability: age ceiling, per territory -----------------------------------------------


async def kids(stack: Stack) -> Browser:
    b = await stack.signup()
    kid = (await b.post(f"{API}/profiles", json={"name": "Tolu", "kids": True})).json()
    r = await b.post(f"{API}/profiles/{kid['id']}/select")
    assert r.status_code == 200
    return b


async def test_kids_profiles_see_only_titles_within_their_age(cat: Stack) -> None:
    child = await kids(cat)
    visible = set(await all_ids(child))
    allowed = {t["id"] for t in SEED["titles"] if t["age_rating"] in ("All", "10+")}
    assert visible and visible <= allowed
    assert OKADA not in visible
    r = await get(child, f"/titles/{OKADA}")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "TITLE_AGE_RESTRICTED"
    hits = (await get(child, "/search", q="Okada Kings")).json()["items"]
    assert OKADA not in {h["title"]["id"] for h in hits if h["type"] == "title"}
    # The adult profile on the same account still sees it.
    adult = await cat.signup("bola@example.com", "Bola")
    assert OKADA in set(await all_ids(adult))


async def test_age_ratings_follow_the_viewers_territory(cat: Stack) -> None:
    """A 16+ title rated 7 in Ghana: kids in Ghana see it (with Ghana's label), not in Nigeria."""
    child = await kids(cat)
    await sql("INSERT INTO title_age_ratings VALUES (:t, 'GH', 'PG', 7)", t=OKADA)
    await _flush_cache()
    assert OKADA in set(await all_ids(child, "GH"))
    assert OKADA not in set(await all_ids(child, "NG"))
    gh = (await get(child, f"/titles/{OKADA}", "GH")).json()
    assert gh["age_rating"] == "PG"
    guest = await cat.browser()
    assert (await get(guest, f"/titles/{OKADA}", "NG")).json()["age_rating"] == "16+"


# ---- Search ---------------------------------------------------------------------------------


async def add_title(title_id: str, name: str, lang: str, country: str = "NG") -> None:
    await sql(
        "INSERT INTO titles (id, slug, title, kind, status, year, runtime_min, age_rating, "
        "min_age, tagline, synopsis, country, original_language, quality, is_new, popularity, "
        "rating_avg, rating_count, video_ready_at) VALUES (:id, :id, :name, 'movie', "
        "'published', 2026, 95, 'All', 0, '', '', :country, :lang, 'HD', true, 50, 4, 10, now())",
        id=title_id,
        name=name,
        lang=lang,
        country=country,
    )
    await sql(
        "INSERT INTO licences (title_id, licence_type, source, proof_url, owner, starts_at, "
        "ends_at, territory_mode, tier, drm_required, downloads, clips, live_commentary, "
        "guest_playback, translation) VALUES (:id, 'direct_exclusive', 'Test source', "
        "'https://example.org/licence', 'Test owner', now() - interval '1 day', "
        "now() + interval '1 year', 'deny', 'free', false, false, false, false, false, true)",
        id=title_id,
    )
    await _flush_cache()


async def titles_found(b: Browser, q: str) -> list[str]:
    r = await get(b, "/search", q=q)
    assert r.status_code == 200, r.text
    return [h["title"]["title"] for h in r.json()["items"] if h["type"] == "title"]


async def test_search_ignores_diacritics_in_yoruba_igbo_and_hausa(cat: Stack) -> None:
    await add_title("ttl_yoruba", "Ọmọ Ìyá Mi", "yo")
    await add_title("ttl_igbo", "Ụlọ Nne m", "ig")
    await add_title("ttl_hausa", "Ɗan Ƙauye", "ha")
    b = await cat.browser()
    # Plain letters find the marked titles...
    assert "Ọmọ Ìyá Mi" in await titles_found(b, "omo iya")
    assert "Ụlọ Nne m" in await titles_found(b, "ulo nne")
    assert "Ɗan Ƙauye" in await titles_found(b, "dan kauye")
    # ...marked letters find them too, typed any way...
    assert "Ọmọ Ìyá Mi" in await titles_found(b, "ỌMỌ")
    assert "Ɗan Ƙauye" in await titles_found(b, "ƙauye")
    # ...and diacritics typed on a plain title still match.
    assert "The Lantern Fox of Kōri" in await titles_found(b, "kori")
    assert "Okada Kings" in await titles_found(b, "Ọkada")
    # Exact matches are not "close matches".
    r = (await get(b, "/search", q="omo iya mi")).json()
    assert r["items"][0]["title"]["title"] == "Ọmọ Ìyá Mi"
    assert r["close_matches"] is False


async def test_search_tolerates_typos_and_word_order(cat: Stack) -> None:
    b = await cat.browser()
    typo = (await get(b, "/search", q="okda kngs")).json()
    assert typo["items"][0]["title"]["title"] == "Okada Kings"
    assert typo["close_matches"] is True
    assert (await titles_found(b, "kings okada"))[0] == "Okada Kings"
    assert (await get(b, "/search", q="xqzvw")).json() == {
        "query": "xqzvw",
        "items": [],
        "close_matches": False,
    }
    assert (await get(b, "/search", q="   ")).json()["items"] == []


async def test_search_finds_people_genres_and_moods(cat: Stack) -> None:
    b = await cat.browser()
    person = (await get(b, "/titles/okada-kings")).json()["cast"][0]["person"]
    hits = (await get(b, "/search", q=person["name"])).json()["items"]
    assert hits[0]["type"] == "person"
    assert hits[0]["person"]["slug"] == person["slug"]
    assert "Okada Kings" in hits[0]["known_for"]
    # A strong person match also lists their titles.
    assert OKADA in {h["title"]["id"] for h in hits if h["type"] == "title"}
    genre = (await get(b, "/search", q="comedy")).json()["items"][0]
    assert genre == {"type": "genre", "genre": {"slug": "comedy", "name": "Comedy"}, "score": 0.97}
    mood = (await get(b, "/search", q="scared")).json()["items"][0]
    assert mood["type"] == "mood"


async def test_popular_searches_count_what_people_found(cat: Stack) -> None:
    b = await cat.browser()
    seeded = (await get(b, "/search/popular")).json()["items"]
    assert len(seeded) == 6
    for _ in range(3):
        await get(b, "/search", q="harmattan letters")
    await get(b, "/search", q="xqzvw")
    await _flush_cache()
    popular = [i["query"] for i in (await get(b, "/search/popular")).json()["items"]]
    assert popular[0] == "Harmattan Letters"
    assert "xqzvw" not in popular


async def test_search_is_rate_limited(cat: Stack) -> None:
    b = await cat.browser()
    codes = [(await get(b, "/search", q="okada")).status_code for _ in range(61)]
    assert codes[:60] == [200] * 60
    assert codes[60] == 429


# ---- Library ---------------------------------------------------------------------------------


async def test_the_library_keeps_only_catalogue_titles(cat: Stack) -> None:
    b = await cat.signup()
    at = datetime.now(UTC).isoformat()
    r = await b.put(
        f"{API}/me/watchlist",
        json={"items": [{"id": OKADA, "added_at": at}, {"id": "ttl_gone", "added_at": at}]},
    )
    assert [i["id"] for i in r.json()["watchlist"]] == [OKADA]
    r = await b.put(
        f"{API}/me/progress",
        json={
            "title_id": "ttl_gone",
            "slug": "gone",
            "kind": "movie",
            "episode": None,
            "next_episode": None,
            "position_sec": 10,
            "duration_sec": 100,
            "finished": False,
            "updated_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
            "episodes": {},
        },
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "TITLE_NOT_FOUND"


async def _flush_cache() -> None:
    """Direct database edits skip Studio, so tests drop cached answers themselves."""
    redis = Redis.from_url(TEST_REDIS_URL)
    await redis.incr("cat:gen")
    await redis.aclose()


async def test_the_web_server_names_the_viewer_only_with_the_render_key(stack: Stack) -> None:
    """Server renders come from the web server's own address and region: with RENDER_KEY they
    may name the viewer's country and IP; without it those headers are ignored."""
    from asgi_lifespan import LifespanManager
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    await seed()
    key = "k" * 40
    app = create_app(make_settings(country_header="cf-ipcountry", render_key=key))
    regional = f"{API}/titles/{REGIONAL['id']}"
    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as http,
    ):
        viewer = {"x-afterglow-viewer-country": "US", "cf-ipcountry": "NG"}
        assert (await http.get(regional, headers=viewer)).status_code == 200
        wrong = {**viewer, "x-afterglow-render-key": "k" * 39}
        assert (await http.get(regional, headers=wrong)).status_code == 200
        right = {**viewer, "x-afterglow-render-key": key}
        r = await http.get(regional, headers=right)
        assert r.json()["error"]["code"] == "TITLE_NOT_AVAILABLE_IN_REGION"
        # The search limit counts each named viewer, not the web server.
        for n in range(61):
            h = {"x-afterglow-render-key": key, "x-afterglow-viewer-ip": f"10.0.0.{n}"}
            assert (
                await http.get(f"{API}/search", params={"q": "okada"}, headers=h)
            ).status_code == 200
        h = {"x-afterglow-render-key": key, "x-afterglow-viewer-ip": "not-an-ip"}
        codes = [
            (await http.get(f"{API}/search", params={"q": "ok"}, headers=h)).status_code
            for _ in range(61)
        ]
        assert codes[-1] == 429


async def test_a_browser_cannot_forge_the_viewer_headers(stack: Stack) -> None:
    """Only the web server, holding RENDER_KEY, may name a viewer. A browser that sends the
    viewer headers itself (with no key, an empty one, a wrong one or a key-shaped guess), or the
    usual proxy headers, gets its real territory and its real IP's rate limit."""
    from asgi_lifespan import LifespanManager
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    await seed()
    key = "k" * 40
    app = create_app(make_settings(country_header="cf-ipcountry", render_key=key))
    regional = f"{API}/titles/{REGIONAL['id']}"
    forged_keys: list[dict[str, str]] = [
        {},
        {"x-afterglow-render-key": ""},
        {"x-afterglow-render-key": "k" * 39},
        {"x-afterglow-render-key": "k" * 41},
        {"x-afterglow-render-key": "K" * 40},
    ]
    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as http,
    ):
        for forged in forged_keys:
            # The CDN says Nigeria, where the title is licensed; the forged header says the US.
            h = {**forged, "cf-ipcountry": "NG", "x-afterglow-viewer-country": "US"}
            assert (await http.get(regional, headers=h)).status_code == 200, forged
        # A new IP on every request, by every header a client might try: one limit for all.
        codes = []
        for n in range(61):
            forged = forged_keys[n % len(forged_keys)]
            ip = f"203.0.113.{n}"
            h = {
                **forged,
                "x-afterglow-viewer-ip": ip,
                "x-forwarded-for": ip,
                "x-real-ip": ip,
                "forwarded": f"for={ip}",
            }
            r = await http.get(f"{API}/search", params={"q": "okada"}, headers=h)
            codes.append(r.status_code)
        assert codes[:60] == [200] * 60
        assert codes[60] == 429


async def test_the_render_key_rotates_without_downtime(stack: Stack) -> None:
    """During a rotation both keys work; once RENDER_KEY_PREVIOUS is cleared the old one is a
    stranger like any browser."""
    from asgi_lifespan import LifespanManager
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    await seed()
    old, new = "o" * 40, "n" * 40
    regional = f"{API}/titles/{REGIONAL['id']}"
    viewer = {"cf-ipcountry": "NG", "x-afterglow-viewer-country": "US"}

    async def named_as_us(settings_key: Mapping[str, str | None], given: str) -> bool:
        app = create_app(make_settings(country_header="cf-ipcountry", **settings_key))
        async with (
            LifespanManager(app),
            AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as http,
        ):
            r = await http.get(regional, headers={**viewer, "x-afterglow-render-key": given})
            return r.status_code == 403

    assert await named_as_us({"render_key": old}, old)
    rotating = {"render_key": new, "render_key_previous": old}
    assert await named_as_us(rotating, old)
    assert await named_as_us(rotating, new)
    assert not await named_as_us({"render_key": new}, old)
    assert await named_as_us({"render_key": new}, new)


# ---- Server-render cache scope (D-069) -------------------------------------------------------


async def test_the_render_scope_names_what_a_page_depends_on(cat: Stack) -> None:
    guest = await cat.browser()
    g = (await get(guest, "/catalogue/scope")).json()
    assert g["territory"] == "NG" and g["age_ceiling"] is None and not g["signed_in"]
    assert g["version"] is not None
    child = await kids(cat)
    c = (await get(child, "/catalogue/scope")).json()
    assert c["age_ceiling"] == 10 and c["signed_in"] and c["version"] == g["version"]
    # Any Studio, licence or status change moves the version on.
    await invalidate(cat.app.state.redis)
    assert (await get(guest, "/catalogue/scope")).json()["version"] != g["version"]


async def test_the_render_scope_version_moves_past_a_licence_boundary(cat: Stack) -> None:
    from datetime import UTC, datetime, timedelta

    from app.modules.catalogue.cache import version

    redis = cat.app.state.redis
    soon = datetime.now(UTC) + timedelta(seconds=1)
    later = datetime.now(UTC) + timedelta(days=3)
    boundaries = [soon, later]

    async def next_boundary() -> datetime:
        return boundaries[0]

    first = await version(redis, next_boundary)
    assert first.endswith(str(soon.timestamp()))
    assert await version(redis, next_boundary) == first
    boundaries.pop(0)
    await asyncio.sleep(1.1)
    # The boundary passed: the next one is looked up, and the version is new.
    second = await version(redis, next_boundary)
    assert second != first and second.endswith(str(later.timestamp()))


async def test_only_the_web_server_may_name_the_age_ceiling(stack: Stack) -> None:
    from asgi_lifespan import LifespanManager
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app

    await seed()
    key = "k" * 40
    app = create_app(make_settings(render_key=key))
    async with (
        LifespanManager(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as http,
    ):
        okada = f"{API}/titles/{OKADA}"
        kid = {"x-afterglow-viewer-max-age": "10"}
        # A browser naming a ceiling is ignored (a guest has none): no way to lower or lift it.
        assert (await http.get(okada, headers=kid)).status_code == 200
        named = {**kid, "x-afterglow-render-key": key}
        r = await http.get(okada, headers=named)
        assert r.json()["error"]["code"] == "TITLE_AGE_RESTRICTED"
        scope = (await http.get(f"{API}/catalogue/scope", headers=named)).json()
        assert scope["age_ceiling"] == 10
        for bad in ("abc", "-1", "99", ""):
            h = {"x-afterglow-render-key": key, "x-afterglow-viewer-max-age": bad}
            assert (await http.get(okada, headers=h)).status_code == 200, bad
        none = {"x-afterglow-render-key": key, "x-afterglow-viewer-max-age": "none"}
        assert (await http.get(okada, headers=none)).status_code == 200
