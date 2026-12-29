"""Catalogue reads: summaries in a few batched queries (no N+1), keyset-paginated listings,
title detail, similar titles, facets, the home feed and people's titles. Every query applies
`availability.available` for the viewer's scope."""

import base64
import binascii
import json
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import (
    ColumnElement,
    Select,
    and_,
    case,
    exists,
    func,
    literal,
    or_,
    select,
    tuple_,
)
from sqlalchemy import String as SqlString
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.catalogue import availability as rule
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import (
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
    TitleAgeRating,
    TitleGenre,
    TitleLanguage,
    TitleMood,
    Trailer,
)
from app.modules.catalogue.schemas import (
    ArtworkOut,
    Availability,
    CollectionOut,
    CountryRef,
    CreditOut,
    EpisodeOut,
    Facets,
    HeroEntry,
    HomeFeed,
    Moment,
    NamedRef,
    RankedTitle,
    ReactionPeak,
    SeasonOut,
    SortOrder,
    Top10,
    TrailerOut,
    YearRange,
)
from app.modules.catalogue.schemas import TitleDetail as TitleDetailOut
from app.modules.catalogue.schemas import TitlePage as TitlePageOut
from app.modules.catalogue.schemas import TitleSummary as TitleSummaryOut
from app.modules.catalogue.still_urls import art_urls
from app.modules.circles import heat as reaction_heat
from app.modules.circles import live

ROW_LIMIT = 20
SIMILAR_LIMIT = 12


def now() -> datetime:
    return datetime.now(UTC)


def visible_ids(scope: Scope, at: datetime) -> Select[Any]:
    return (
        select(Title.id)
        .join(Licence, Licence.title_id == Title.id)
        .where(rule.available(scope, at))
    )


# ---- Summaries -----------------------------------------------------------------------------


async def _grouped(db: AsyncSession, stmt: Any) -> dict[Any, list[Any]]:
    out: dict[str, list[Any]] = defaultdict(list)
    for row in (await db.execute(stmt)).all():
        out[row[0]].append(row[1] if len(row) == 2 else tuple(row[1:]))
    return out


async def summaries(db: AsyncSession, ids: list[str], scope: Scope) -> dict[str, TitleSummaryOut]:
    """Summaries for `ids` (already known to be visible), keyed by id."""
    if not ids:
        return {}
    rows = (
        await db.execute(
            select(Title, Artwork, Licence)
            .join(Licence, Licence.title_id == Title.id)
            .outerjoin(Artwork, Artwork.title_id == Title.id)
            .where(Title.id.in_(ids))
        )
    ).all()
    genres = await _grouped(
        db,
        select(TitleGenre.title_id, Genre.slug, Genre.name)
        .join(Genre, Genre.slug == TitleGenre.genre)
        .where(TitleGenre.title_id.in_(ids))
        .order_by(TitleGenre.title_id, TitleGenre.position),
    )
    moods = await _grouped(
        db,
        select(TitleMood.title_id, TitleMood.mood)
        .where(TitleMood.title_id.in_(ids))
        .order_by(TitleMood.title_id, TitleMood.position),
    )
    langs = await _grouped(
        db,
        select(TitleLanguage.title_id, TitleLanguage.kind, TitleLanguage.language)
        .where(TitleLanguage.title_id.in_(ids))
        .order_by(TitleLanguage.title_id, TitleLanguage.kind, TitleLanguage.position),
    )
    seasons = dict(
        (
            await db.execute(
                select(Season.title_id, func.count())
                .where(Season.title_id.in_(ids))
                .group_by(Season.title_id)
            )
        ).all()
    )
    own_ratings = dict(
        (
            await db.execute(
                select(TitleAgeRating.title_id, TitleAgeRating.label).where(
                    TitleAgeRating.title_id.in_(ids),
                    TitleAgeRating.territory == scope.territory,
                )
            )
        ).all()
    )
    out: dict[str, TitleSummaryOut] = {}
    for title, art, licence in rows:
        tl = langs.get(title.id, [])
        out[title.id] = TitleSummaryOut(
            id=title.id,
            slug=title.slug,
            title=title.title,
            kind=title.kind,
            year=title.year,
            runtime_min=title.runtime_min,
            seasons_count=seasons.get(title.id, 0) if title.kind == "series" else None,
            age_rating=own_ratings.get(title.id, title.age_rating),
            rating=round(title.rating_avg, 1),
            rating_count=title.rating_count,
            genres=[NamedRef(slug=s, name=n) for s, n in genres.get(title.id, [])],
            country=title.country,
            original_language=title.original_language,
            audio_languages=[code for kind, code in tl if kind == "audio"],
            subtitle_languages=[code for kind, code in tl if kind == "subtitle"],
            auto_translate=licence.translation,
            moods=moods.get(title.id, []),
            synopsis=title.synopsis,
            quality=title.quality,
            is_new=title.is_new,
            guest_playback_allowed=licence.guest_playback,
            downloads_allowed=licence.downloads and not licence.drm_required,
            clips_allowed=licence.clips,
            artwork=ArtworkOut(
                key=art.key if art else title.slug[:40],
                kicker=art.kicker if art else None,
                scene=art.scene if art else None,
                subject=art.subject if art else None,
                palette=art.palette if art else None,
            ),
        )
    return out


async def ordered(db: AsyncSession, ids: list[str], scope: Scope) -> list[TitleSummaryOut]:
    found = await summaries(db, ids, scope)
    return [found[i] for i in ids if i in found]


# ---- Listing -------------------------------------------------------------------------------


@dataclass(frozen=True)
class TitleQuery:
    kind: str | None = None
    genre: str | None = None
    country: str | None = None
    language: str | None = None
    mood: str | None = None
    subtitles: str | None = None
    year_from: int | None = None
    year_to: int | None = None
    min_rating: float | None = None
    max_runtime: int | None = None
    sort: SortOrder = "popular"
    ids: tuple[str, ...] | None = None
    cursor: str | None = None
    limit: int = 20


def _sort_keys(q: TitleQuery) -> list[Any]:
    if q.ids is not None:
        ids = list(q.ids)
        array = literal(ids, type_=ARRAY(SqlString))
        pos = func.coalesce(
            func.array_position(array, Title.id), func.array_position(array, Title.slug)
        )
        return [pos, Title.id]
    match q.sort:
        case "newest":
            return [-Title.year, -Title.popularity, Title.id]
        case "rating":
            return [-Title.rating_avg, -Title.popularity, Title.id]
        case "title":
            return [func.lower(Title.title), Title.id]
        case _:
            return [-Title.popularity, Title.id]


def encode_cursor(values: list[Any]) -> str:
    return base64.urlsafe_b64encode(json.dumps(values).encode()).decode().rstrip("=")


def decode_cursor(cursor: str, width: int) -> list[Any]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        values = json.loads(raw)
    except (binascii.Error, ValueError, UnicodeDecodeError):
        values = None
    if (
        not isinstance(values, list)
        or len(values) != width
        or not all(isinstance(v, str | int | float) for v in values)
    ):
        raise AppError("INVALID_CURSOR", "The page cursor is not valid.", 400)
    return values


def _filters(q: TitleQuery) -> list[ColumnElement[bool]]:
    where: list[ColumnElement[bool]] = []
    if q.ids is not None:
        where.append(or_(Title.id.in_(q.ids), Title.slug.in_(q.ids)))
    if q.kind:
        where.append(Title.kind == q.kind)
    if q.genre:
        where.append(exists().where(TitleGenre.title_id == Title.id, TitleGenre.genre == q.genre))
    if q.country:
        where.append(Title.country == q.country.upper())
    for kind, code in (("audio", q.language), ("subtitle", q.subtitles)):
        if code:
            where.append(
                exists().where(
                    TitleLanguage.title_id == Title.id,
                    TitleLanguage.kind == kind,
                    TitleLanguage.language == code,
                )
            )
    if q.mood:
        where.append(exists().where(TitleMood.title_id == Title.id, TitleMood.mood == q.mood))
    if q.year_from is not None:
        where.append(Title.year >= q.year_from)
    if q.year_to is not None:
        where.append(Title.year <= q.year_to)
    if q.min_rating is not None:
        where.append(Title.rating_avg >= q.min_rating)
    if q.max_runtime is not None:
        where.append(Title.runtime_min <= q.max_runtime)
    return where


async def list_titles(db: AsyncSession, q: TitleQuery, scope: Scope) -> TitlePageOut:
    keys = _sort_keys(q)
    stmt = (
        select(Title.id, *keys)
        .join(Licence, Licence.title_id == Title.id)
        .where(rule.available(scope, now()), *_filters(q))
        .order_by(*keys)
        .limit(q.limit + 1)
    )
    if q.cursor:
        stmt = stmt.where(tuple_(*keys) > tuple_(*decode_cursor(q.cursor, len(keys))))
    rows = (await db.execute(stmt)).all()
    page = rows[: q.limit]
    next_cursor = encode_cursor(list(page[-1][1:])) if len(rows) > q.limit and page else None
    return TitlePageOut(
        items=await ordered(db, [r[0] for r in page], scope), next_cursor=next_cursor
    )


# ---- One title -----------------------------------------------------------------------------


async def find_title(db: AsyncSession, key: str) -> Title | None:
    return (await db.scalars(select(Title).where(or_(Title.id == key, Title.slug == key)))).first()


async def facts(db: AsyncSession, title: Title, territory: str) -> rule.Facts:
    licence = await db.get(Licence, title.id)
    territories = frozenset(
        (
            await db.scalars(
                select(LicenceTerritory.country).where(LicenceTerritory.title_id == title.id)
            )
        ).all()
    )
    own = await db.get(TitleAgeRating, (title.id, territory))
    return rule.Facts(
        status=title.status,
        publish_at=title.publish_at,
        has_licence=licence is not None,
        licence_complete=bool(
            licence and licence.licence_type and licence.source and licence.proof_url
        ),
        starts_at=licence.starts_at if licence else None,
        ends_at=licence.ends_at if licence else None,
        territory_mode=licence.territory_mode if licence else "allow",
        territories=territories,
        min_age=own.min_age if own else title.min_age,
    )


MESSAGES = {
    rule.NOT_FOUND: ("We could not find that title.", 404),
    rule.NOT_IN_REGION: ("This title isn’t available in your region.", 403),
    rule.AGE_RESTRICTED: ("This title isn’t available on this profile.", 403),
}


async def require_available(db: AsyncSession, key: str, scope: Scope) -> Title:
    """The title, or the error that says why the viewer can't have it."""
    title = await find_title(db, key)
    code = (
        rule.NOT_FOUND
        if title is None
        else rule.problem(await facts(db, title, scope.territory), scope, now())
    )
    if code is not None or title is None:
        message, status = MESSAGES[code or rule.NOT_FOUND]
        raise AppError(code or rule.NOT_FOUND, message, status)
    return title


async def _regions(db: AsyncSession, licence: Licence) -> str:
    countries = (
        await db.execute(
            select(LicenceTerritory.country, Country.name)
            .outerjoin(Country, Country.code == LicenceTerritory.country)
            .where(LicenceTerritory.title_id == licence.title_id)
            .order_by(Country.name, LicenceTerritory.country)
        )
    ).all()
    names = [name or code for code, name in countries]
    if licence.territory_mode == "deny":
        if not names:
            return "Available worldwide"
        return f"Available worldwide except {_join(names)}"
    return f"Available in {_join(names)}"


def _join(names: list[str]) -> str:
    if len(names) > 4:
        return f"{', '.join(names[:3])} and {len(names) - 3} more countries"
    if len(names) == 1:
        return names[0]
    return f"{', '.join(names[:-1])} and {names[-1]}"


async def title_detail(db: AsyncSession, key: str, scope: Scope) -> TitleDetailOut:
    """The title page. Its reaction heat is as fresh as the cached answer (a minute or so)."""
    title = await require_available(db, key, scope)
    summary = (await summaries(db, [title.id], scope))[title.id]
    licence = await db.get(Licence, title.id)
    assert licence is not None  # required_available checked it
    credits = (
        await db.execute(
            select(Credit.kind, Credit.role, Person.slug, Person.name)
            .join(Person, Person.id == Credit.person_id)
            .where(Credit.title_id == title.id)
            .order_by(Credit.kind, Credit.position)
        )
    ).all()
    seasons = (
        await db.scalars(select(Season).where(Season.title_id == title.id).order_by(Season.number))
    ).all()
    episodes = await _grouped(
        db,
        select(Episode.season_id, Episode)
        .where(Episode.season_id.in_([s.id for s in seasons]), Episode.status != "draft")
        .order_by(Episode.season_id, Episode.number),
    )
    at = now()
    bars, peaks = await reaction_heat.heat(db, title.id, title.runtime_min * 60)
    trailer = await db.get(Trailer, title.id)
    return TitleDetailOut(
        **summary.model_dump(),
        tagline=title.tagline,
        cast=[
            CreditOut(person=NamedRef(slug=slug, name=name), role=role)
            for kind, role, slug, name in credits
            if kind == "cast"
        ],
        crew=[
            CreditOut(person=NamedRef(slug=slug, name=name), role=role)
            for kind, role, slug, name in credits
            if kind == "crew"
        ],
        seasons=[
            SeasonOut(
                number=s.number,
                year=s.year,
                episodes=[
                    EpisodeOut(
                        id=e.id,
                        number=e.number,
                        title=e.title,
                        synopsis=e.synopsis,
                        runtime_min=e.runtime_min,
                        still=art_urls(e.still_key)[0],
                        still_srcset=art_urls(e.still_key)[1],
                        releases_at=None if rule.episode_is_out(e, at) else e.publish_at,
                    )
                    for e in episodes.get(s.id, [])
                ],
            )
            for s in seasons
            if episodes.get(s.id)
        ],
        reaction_heat=bars,
        reaction_peaks=[ReactionPeak.model_validate(p) for p in peaks],
        trailer=TrailerOut.model_validate(
            {"duration_sec": trailer.duration_sec, "sources": trailer.sources}
        )
        if trailer
        else None,
        availability=Availability(
            regions=await _regions(db, licence),
            downloads=summary.downloads_allowed,
            clips=licence.clips,
            drm_required=licence.drm_required,
        ),
    )


async def similar(db: AsyncSession, key: str, scope: Scope) -> list[TitleSummaryOut]:
    """Titles sharing genres, moods or origin with this one, best matches first (the mock's
    scoring: 3 per shared genre, 2 per shared mood, 1.5 same country, 0.5 same kind)."""
    base = await require_available(db, key, scope)
    shared_genres = (
        select(func.count())
        .select_from(TitleGenre)
        .where(
            TitleGenre.title_id == Title.id,
            TitleGenre.genre.in_(
                select(TitleGenre.genre).where(TitleGenre.title_id == base.id).scalar_subquery()
            ),
        )
        .scalar_subquery()
    )
    shared_moods = (
        select(func.count())
        .select_from(TitleMood)
        .where(
            TitleMood.title_id == Title.id,
            TitleMood.mood.in_(
                select(TitleMood.mood).where(TitleMood.title_id == base.id).scalar_subquery()
            ),
        )
        .scalar_subquery()
    )
    score = (
        shared_genres * 3
        + shared_moods * 2
        + case((Title.country == base.country, 1.5), else_=0)
        + case((Title.kind == base.kind, 0.5), else_=0)
        + Title.popularity / 100.0
    )
    ids = (
        await db.scalars(
            visible_ids(scope, now())
            .where(Title.id != base.id)
            .order_by(score.desc(), Title.id)
            .limit(SIMILAR_LIMIT)
        )
    ).all()
    return await ordered(db, list(ids), scope)


async def person_titles(db: AsyncSession, slug: str, scope: Scope) -> list[TitleSummaryOut]:
    ids = (
        await db.scalars(
            visible_ids(scope, now())
            .where(
                exists().where(
                    Credit.title_id == Title.id,
                    Credit.person_id == Person.id,
                    Person.slug == slug,
                )
            )
            .order_by(Title.popularity.desc(), Title.id)
            .limit(50)
        )
    ).all()
    return await ordered(db, list(ids), scope)


# ---- Facets and home -----------------------------------------------------------------------


async def facets(db: AsyncSession, scope: Scope) -> Facets:
    visible = visible_ids(scope, now()).subquery()
    genres = (
        await db.execute(
            select(Genre.slug, Genre.name)
            .where(
                exists().where(
                    TitleGenre.genre == Genre.slug, TitleGenre.title_id.in_(select(visible.c.id))
                )
            )
            .order_by(Genre.position)
        )
    ).all()
    countries = (
        await db.execute(
            select(Country.code, Country.name)
            .where(
                exists().where(Title.country == Country.code, Title.id.in_(select(visible.c.id)))
            )
            .order_by(Country.name)
        )
    ).all()
    languages = (
        await db.execute(
            select(Language.code, Language.name)
            .where(
                exists().where(
                    TitleLanguage.language == Language.code,
                    TitleLanguage.kind == "audio",
                    TitleLanguage.title_id.in_(select(visible.c.id)),
                )
            )
            .order_by(Language.name)
        )
    ).all()
    moods = (await db.execute(select(Mood.slug, Mood.name).order_by(Mood.position))).all()
    low, high = (
        await db.execute(
            select(func.min(Title.year), func.max(Title.year)).where(
                Title.id.in_(select(visible.c.id))
            )
        )
    ).one()
    year = now().year
    return Facets(
        genres=[NamedRef(slug=s, name=n) for s, n in genres],
        countries=[CountryRef(code=c, name=n) for c, n in countries],
        languages=[CountryRef(code=c, name=n) for c, n in languages],
        moods=[NamedRef(slug=s, name=n) for s, n in moods],
        years=YearRange(min=low or year, max=high or year),
    )


def _active(at: datetime) -> ColumnElement[bool]:
    return and_(
        or_(Collection.starts_at.is_(None), Collection.starts_at <= at),
        or_(Collection.ends_at.is_(None), Collection.ends_at > at),
    )


async def home(
    db: AsyncSession, scope: Scope, redis: Redis | None = None, stale: int = 180
) -> HomeFeed:
    """Home. Watching counts and Moments are live figures, as fresh as the cached answer."""
    at = now()
    visible = visible_ids(scope, at).subquery()
    placed = (
        await db.execute(
            select(Collection, CollectionItem.title_id, CollectionItem.badge)
            .join(CollectionItem, CollectionItem.collection_id == Collection.id)
            .where(_active(at), CollectionItem.title_id.in_(select(visible.c.id)))
            .order_by(Collection.position, CollectionItem.position)
        )
    ).all()
    top_ids = list(
        (
            await db.scalars(
                select(visible.c.id)
                .join(Title, Title.id == visible.c.id)
                .order_by(Title.popularity.desc(), Title.id)
                .limit(10)
            )
        ).all()
    )
    groups: dict[str, list[tuple[str, str | None]]] = defaultdict(list)
    collections: dict[str, Collection] = {}
    for collection, title_id, badge in placed:
        collections[collection.id] = collection
        if len(groups[collection.id]) < ROW_LIMIT:
            groups[collection.id].append((title_id, badge))
    all_ids = {t for items in groups.values() for t, _ in items} | set(top_ids)
    found = await summaries(db, list(all_ids), scope)
    hero: list[HeroEntry] = []
    rows: list[CollectionOut] = []
    for cid, items in groups.items():
        collection = collections[cid]
        if collection.kind == "hero":
            hero += [
                HeroEntry(title=found[t], badge=badge or "Featured", watching_now=0)
                for t, badge in items[:3]
            ]
        else:
            rows.append(
                CollectionOut(
                    slug=collection.slug,
                    title=collection.title,
                    items=[found[t] for t, _ in items],
                )
            )
    moments: list[Moment] = []
    if redis is not None:
        counts = await live.watching_many(redis, [h.title.id for h in hero], stale)
        hero = [h.model_copy(update={"watching_now": counts.get(h.title.id, 0)}) for h in hero]
        moments = await _moments(db, redis, scope, visible, stale)
    country = await db.get(Country, scope.territory)
    return HomeFeed(
        hero=hero,
        top10=Top10(
            country=scope.territory,
            country_name=country.name if country else scope.territory,
            items=[RankedTitle(rank=i + 1, title=found[t]) for i, t in enumerate(top_ids)],
        ),
        moments=moments,
        rows=rows,
    )


MOMENTS = 8


async def _moments(
    db: AsyncSession, redis: Redis, scope: Scope, visible: Any, stale: int
) -> list[Moment]:
    """Scenes people are reacting to right now, one per title, among the titles this viewer
    may see. Spoiler-free: a title and a time, never what happens."""
    scenes = await live.hot_scenes(redis, MOMENTS * 5)
    if not scenes:
        return []
    allowed = set(
        await db.scalars(select(visible.c.id).where(visible.c.id.in_({t for t, _b, _n in scenes})))
    )
    best: dict[str, tuple[int, float]] = {}
    for title_id, scene, score in scenes:
        if title_id in allowed and title_id not in best:
            best[title_id] = (scene, score)
        if len(best) >= MOMENTS:
            break
    if not best:
        return []
    found = await summaries(db, list(best), scope)
    counts = await live.watching_many(redis, list(best), stale)
    top = max(score for _s, score in best.values())
    return [
        Moment(
            id=f"m_{title_id}_{scene}",
            title=found[title_id],
            at_sec=scene * live.MOMENT_BIN_SEC,
            live_count=counts.get(title_id, 0),
            reaction_level=round(score / top, 3),
        )
        for title_id, (scene, score) in best.items()
        if title_id in found
    ]


async def next_boundary(db: AsyncSession) -> datetime | None:
    """The next time any title's availability or a placement changes on its own: a licence
    starting or ending, a scheduled title or episode publishing, a collection opening or
    closing."""
    at = now()
    candidates = [
        select(func.min(Licence.starts_at)).where(Licence.starts_at > at),
        select(func.min(Licence.ends_at)).where(Licence.ends_at > at),
        select(func.min(Title.publish_at)).where(
            Title.status == "scheduled", Title.publish_at > at
        ),
        select(func.min(Episode.publish_at)).where(
            Episode.status == "scheduled", Episode.publish_at > at
        ),
        select(func.min(Collection.starts_at)).where(Collection.starts_at > at),
        select(func.min(Collection.ends_at)).where(Collection.ends_at > at),
    ]
    values = [(await db.execute(stmt)).scalar() for stmt in candidates]
    times = [v for v in values if v is not None]
    return min(times) if times else None
