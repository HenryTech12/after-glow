"""Blocked words managed in Studio (D-077): moderators list, add, remove and test words; the
list merges the built-in words, CIRCLE_BLOCKED_WORDS and the table (seeded with a starter list
of Pidgin and Yorùbá insults); every change is audit-logged and applies to the next comment.
An allow test and a deny test for each rule."""

from typing import Any

import pytest

from app.core.config import Settings
from app.modules.circles import filters
from app.modules.circles.starter_words import STARTER_WORDS
from tests.conftest import Browser, Stack, make_settings
from tests.test_catalogue_api import seed
from tests.test_catalogue_studio_api import staff
from tests.test_circles_api import comment, mode, no_slow_mode, viewer
from tests.test_playback_api import one

API = "/api/v1"
WORDS = f"{API}/studio/moderation/blocked-words"
STARTER = STARTER_WORDS[0][0]


@pytest.fixture
def settings() -> Settings:
    return make_settings(
        country_header="cf-ipcountry",
        circle_slow_mode_seconds=5,
        circle_blocked_words="gbese, olodo wahala",
    )


@pytest.fixture
async def cat(stack: Stack) -> Stack:
    await seed()
    return stack


@pytest.fixture
async def ada(cat: Stack) -> Browser:
    b = await viewer(cat, "ada@example.com", "Ada")
    await mode(b, "public")
    return b


@pytest.fixture
async def mod(cat: Stack) -> Browser:
    return await staff(cat, "mod@example.com", "moderator")


def by_word(items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {i["word"]: i for i in items}


async def test_only_moderators_manage_the_list(cat: Stack, ada: Browser) -> None:
    for call in (
        ada.get(WORDS),
        ada.post(WORDS, json={"word": "kpako"}),
        ada.post(f"{WORDS}/test", json={"text": "hello"}),
        ada.delete(f"{WORDS}/{STARTER}"),
    ):
        assert (await call).status_code == 403
    editor = await staff(cat, "ed@example.com", "editor")
    assert (await editor.get(WORDS)).status_code == 403


async def test_the_list_merges_built_in_configured_starter_and_studio_words(mod: Browser) -> None:
    items = by_word((await mod.get(WORDS)).json()["items"])
    assert items["shit"]["source"] == "built_in"
    assert items["gbese"]["source"] == "configured"
    assert items["olodo wahala"] == {**items["olodo wahala"], "kind": "phrase"}
    assert items[STARTER]["source"] == "starter" and items[STARTER]["language"] == "pcm"
    assert {w for w, _ in STARTER_WORDS} <= set(items)


async def test_a_word_added_in_studio_blocks_the_next_comment(mod: Browser, ada: Browser) -> None:
    assert (await comment(ada, 10, "That villain na kpako")).status_code == 201
    r = await mod.post(WORDS, json={"word": "  KPAAKO ", "language": "pcm"})
    assert r.status_code == 201, r.text
    assert r.json() | {"created_at": None} == {
        "word": "kpako",
        "kind": "word",
        "language": "pcm",
        "source": "studio",
        "added_by": "Moderator",
        "created_at": None,
    }
    await no_slow_mode()
    r = await comment(ada, 11, "K.p.a.k.o, all of them")
    assert r.status_code == 422 and r.json()["error"]["code"] == "COMMENT_FILTERED"
    # Removed: allowed again at once.
    assert (await mod.delete(f"{WORDS}/kpako")).status_code == 204
    assert (await comment(ada, 12, "Kpako, all of them")).status_code == 201
    actions = await one(
        "SELECT array_agg(action || ':' || target_id ORDER BY created_at) FROM audit_logs "
        "WHERE action LIKE 'circle.blocked_word.%'"
    )
    assert actions[0] == ["circle.blocked_word.added:kpako", "circle.blocked_word.removed:kpako"]


async def test_starter_and_configured_words_and_phrases_are_refused(
    mod: Browser, ada: Browser
) -> None:
    for text in ("you be olodo", "Ọ̀pọ̀nú ni", "omo   ale!", "gbese everywhere", "Olodo wahala"):
        await no_slow_mode()
        r = await comment(ada, 10, text)
        assert r.status_code == 422 and r.json()["error"]["code"] == "COMMENT_FILTERED", text
    # Words that merely contain a starter word, or sit beside its letters, are fine.
    await no_slow_mode()
    assert (await comment(ada, 10, "Were they at the ode recital? Lovely")).status_code == 201


async def test_a_starter_word_can_be_removed_but_fixed_words_cannot(
    mod: Browser, ada: Browser
) -> None:
    assert (await mod.delete(f"{WORDS}/{STARTER}")).status_code == 204
    assert (await comment(ada, 10, f"{STARTER} talk")).status_code == 201
    for fixed in ("shit", "gbese"):
        r = await mod.delete(f"{WORDS}/{fixed}")
        assert r.status_code == 409 and r.json()["error"]["code"] == "BLOCKED_WORD_FIXED"
    r = await mod.delete(f"{WORDS}/notlisted")
    assert r.status_code == 404 and r.json()["error"]["code"] == "BLOCKED_WORD_NOT_FOUND"
    details = await one(
        "SELECT details FROM audit_logs WHERE action = 'circle.blocked_word.removed'"
    )
    assert details[0] == {"starter": True, "language": "pcm"}


async def test_adding_refuses_duplicates_and_empty_words(mod: Browser) -> None:
    for word in (STARTER, "Shiiit", "gbese"):
        r = await mod.post(WORDS, json={"word": word})
        assert r.status_code == 409 and r.json()["error"]["code"] == "BLOCKED_WORD_EXISTS", word
    for word in ("!!", "a", "1"):
        r = await mod.post(WORDS, json={"word": word})
        assert r.status_code == 422, word
    r = await mod.post(WORDS, json={"word": "kpako", "language": "Pidgin"})
    assert r.status_code == 422


async def test_testing_sample_text_shows_what_matches_without_changing_the_list(
    mod: Browser,
) -> None:
    r = await mod.post(f"{WORDS}/test", json={"text": "This film is lovely"})
    assert r.json() == {"refused": False, "code": None, "message": None, "matches": []}
    r = await mod.post(f"{WORDS}/test", json={"text": "M.u.m.u and sh1t, omo ale"})
    body = r.json()
    assert body["refused"] and body["code"] == "COMMENT_FILTERED"
    assert body["matches"] == ["mumu", "omo ale", "shit"]
    # A candidate word is tried as if listed, and is not added.
    r = await mod.post(f"{WORDS}/test", json={"text": "kpako boy", "word": "kpako"})
    assert r.json()["matches"] == ["kpako"]
    assert "kpako" not in by_word((await mod.get(WORDS)).json()["items"])
    r = await mod.post(f"{WORDS}/test", json={"text": "Read bit.ly/x"})
    assert r.json()["refused"] and r.json()["matches"] == []
    assert await one("SELECT count(*) FROM audit_logs WHERE action LIKE 'circle.blocked%'") == (0,)


def test_matches_reports_words_as_stored() -> None:
    assert filters.matches("f*ck off", frozenset(), frozenset()) == ["fuck"]
    assert filters.matches("Scunthorpe class", frozenset(), frozenset()) == []
    assert filters.matches("olori   buruku", frozenset(), frozenset({"olori buruku"})) == [
        "olori buruku"
    ]
