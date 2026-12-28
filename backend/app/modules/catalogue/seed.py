"""Loads the original placeholder catalogue (seed_catalogue.json, exported from the web app's
mock by frontend/scripts/export-catalogue-seed.mjs) into the database.

Only for development, tests, end-to-end runs and previews: these titles are fictional
placeholders, so production refuses them (D-088: the catalogue holds only titles licensed
directly from their producers or rights owners). Loading is additive and repeatable: titles,
people and collections that already exist are left as they are (Studio edits survive a re-run).
"""

import json
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.models import (
    AGE_RATINGS,
    Artwork,
    Collection,
    CollectionItem,
    Country,
    Credit,
    Episode,
    Genre,
    Language,
    Licence,
    LicenceTerritory,
    Mood,
    Person,
    Season,
    Title,
    TitleGenre,
    TitleLanguage,
    TitleMood,
    Trailer,
)
from app.modules.catalogue.text import person_slug

SEED_FILE = Path(__file__).with_name("seed_catalogue.json")
SEED_OWNER = "Afterglow (original placeholder seed)"
SEED_SOURCE = "Original placeholder title made for Afterglow's preview catalogue"
SEED_PROOF = "https://github.com/HenryTech12/after-glow/blob/main/frontend/mocks/data/seed.ts"
SEED_LICENCE_START = datetime(2026, 1, 1, tzinfo=UTC)
SEED_LICENCE_END = datetime(2029, 1, 1, tzinfo=UTC)


@cache
def seed_data() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(SEED_FILE.read_text(encoding="utf-8"))
    return data


async def _reference(db: AsyncSession, data: dict[str, Any]) -> None:
    model: Any
    for model, key, items in (
        (Genre, "slug", data["genres"]),
        (Mood, "slug", data["moods"]),
    ):
        rows = [{key: k, "name": v, "position": i} for i, (k, v) in enumerate(items.items())]
        stmt = insert(model).values(rows)
        await db.execute(
            stmt.on_conflict_do_update(
                index_elements=[key],
                set_={"name": stmt.excluded.name, "position": stmt.excluded.position},
            )
        )
    for model, items in ((Country, data["countries"]), (Language, data["languages"])):
        stmt = insert(model).values([{"code": k, "name": v} for k, v in items.items()])
        await db.execute(
            stmt.on_conflict_do_update(index_elements=["code"], set_={"name": stmt.excluded.name})
        )


async def _people(db: AsyncSession, names: set[str]) -> dict[str, Any]:
    if names:
        await db.execute(
            insert(Person)
            .values([{"slug": person_slug(n), "name": n} for n in sorted(names)])
            .on_conflict_do_nothing(index_elements=["slug"])
        )
    slugs = [person_slug(n) for n in names]
    rows = await db.execute(select(Person.slug, Person.id).where(Person.slug.in_(slugs)))
    return {slug: pid for slug, pid in rows.all()}


def _title_rows(t: dict[str, Any], now: datetime) -> list[Any]:
    rows: list[Any] = [
        Title(
            id=t["id"],
            slug=t["slug"],
            title=t["title"],
            kind=t["kind"],
            status="published",
            year=t["year"],
            runtime_min=t["runtime_min"],
            age_rating=t["age_rating"],
            min_age=AGE_RATINGS[t["age_rating"]],
            tagline=t["tagline"],
            synopsis=t["synopsis"],
            country=t["country"],
            original_language=t["original_language"],
            quality=t["quality"],
            is_new=t["is_new"],
            popularity=t["popularity"],
            rating_avg=t["rating"],
            rating_count=t["rating_count"],
            intro_start=0,
            intro_end=8,
            credits_start=max(0, t["runtime_min"] * 60 - 300),
            video_ready_at=now,
        ),
        Artwork(
            title_id=t["id"],
            key=t["artwork"]["key"],
            kicker=t["artwork"].get("kicker"),
            scene=t["artwork"].get("scene"),
            subject=t["artwork"].get("subject"),
            palette=t["artwork"].get("palette"),
        ),
        Licence(
            title_id=t["id"],
            licence_type="direct_non_exclusive",
            source=SEED_SOURCE,
            proof_url=SEED_PROOF,
            owner=SEED_OWNER,
            starts_at=SEED_LICENCE_START,
            ends_at=SEED_LICENCE_END,
            territory_mode="allow" if t["territories"] else "deny",
            downloads=t["downloads"],
            clips=t["clips"],
            guest_playback=t["guest_playback"],
            translation=t["translation"],
        ),
    ]
    rows += [TitleGenre(title_id=t["id"], genre=g, position=i) for i, g in enumerate(t["genres"])]
    rows += [TitleMood(title_id=t["id"], mood=m, position=i) for i, m in enumerate(t["moods"])]
    for kind, field in (("audio", "audio_languages"), ("subtitle", "subtitle_languages")):
        rows += [
            TitleLanguage(title_id=t["id"], kind=kind, language=lang, position=i)
            for i, lang in enumerate(t[field])
        ]
    rows += [LicenceTerritory(title_id=t["id"], country=c) for c in t["territories"] or []]
    if t["trailer"]:
        rows.append(
            Trailer(
                title_id=t["id"],
                duration_sec=t["trailer"]["duration_sec"],
                sources=t["trailer"]["sources"],
            )
        )
    return rows


async def load_seed(db: AsyncSession) -> int:
    """Adds the placeholder catalogue; returns how many titles were new."""
    data = seed_data()
    now = datetime.now(UTC)
    await _reference(db, data)
    existing = set((await db.scalars(select(Title.id))).all())
    new = [t for t in data["titles"] if t["id"] not in existing]
    names = {name for t in new for name, _ in t["cast"] + t["crew"]}
    people = await _people(db, names)
    for t in new:
        title, *details = _title_rows(t, now)
        db.add(title)
        await db.flush()
        licence = next(r for r in details if isinstance(r, Licence))
        db.add(licence)
        await db.flush()
        db.add_all(r for r in details if r is not licence)
        await db.flush()
        for kind in ("cast", "crew"):
            db.add_all(
                Credit(
                    title_id=t["id"],
                    person_id=people[person_slug(name)],
                    kind=kind,
                    role=role,
                    position=i,
                )
                for i, (name, role) in enumerate(t[kind])
            )
        for season in t["seasons"]:
            row = Season(title_id=t["id"], number=season["number"], year=season["year"])
            db.add(row)
            await db.flush()
            db.add_all(
                Episode(
                    id=e["id"],
                    season_id=row.id,
                    number=e["number"],
                    title=e["title"],
                    synopsis=e["synopsis"],
                    runtime_min=e["runtime_min"],
                )
                for e in season["episodes"]
            )
    await db.flush()
    await _collections(db, data)
    await _validate_library(db)
    return len(new)


async def _collections(db: AsyncSession, data: dict[str, Any]) -> None:
    have = set((await db.scalars(select(Collection.id))).all())
    placements = [("col_hero", "home-hero", "hero", "Home hero", data["hero"])] + [
        (f"col_{r['slug']}", r["slug"], "row", r["title"], [{"id": i} for i in r["ids"]])
        for r in data["rows"]
    ]
    for position, (cid, slug, kind, title, items) in enumerate(placements):
        if cid in have:
            continue
        db.add(Collection(id=cid, slug=slug, kind=kind, title=title, position=position))
        await db.flush()
        db.add_all(
            CollectionItem(collection_id=cid, title_id=it["id"], position=i, badge=it.get("badge"))
            for i, it in enumerate(items)
        )
    await db.flush()


async def _validate_library(db: AsyncSession) -> None:
    """Drops library rows for titles that do not exist and validates the foreign keys that
    migration 0004 added as NOT VALID (a no-op once they are valid)."""
    for table in ("watch_progress", "watchlist_items"):
        await db.execute(
            text(
                f"DELETE FROM {table} w WHERE NOT EXISTS "  # noqa: S608 (fixed table names)
                "(SELECT 1 FROM titles t WHERE t.id = w.title_id)"
            )
        )
        await db.execute(
            text(f"ALTER TABLE {table} VALIDATE CONSTRAINT fk_{table}_title_id_titles")
        )
