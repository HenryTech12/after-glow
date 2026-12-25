"""Typo- and accent-tolerant search (spec 8.5; D-067) over titles, people, genres and moods.

Text and query are both folded in Postgres with `f_unaccent(lower(…))`, so "omo" finds "Ọmọ",
"dan kauye" finds "Ɗan Ƙauye" and "ulo" finds "Ụlọ". A hit's score is the best of:

- exact (1.0), whole-text prefix (0.95), word prefix (0.9), substring (0.8);
- full-text: every query word is a word of the title, in any order (0.85);
- trigram similarity (pg_trgm), for typos: max(similarity, word_similarity), capped at 0.79 so
  a fuzzy hit is always a close match, never an exact one.

Hits under 0.3 are dropped; people, genres and moods are weighted slightly under titles, and a
strong person match also lists their titles. `close_matches` is true when nothing scored 0.8.
Candidates come from index-backed operators (trigram `%` / `<%` and the tsvector), so the
scoring runs only on plausible rows.
"""

import re
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import (
    ColumnElement,
    Float,
    bindparam,
    case,
    cast,
    exists,
    func,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Artwork, Credit, Genre, Mood, Person, Title
from app.modules.catalogue.schemas import (
    GenreHit,
    MoodHit,
    NamedRef,
    PersonHit,
    PopularQuery,
    PopularSearches,
    SearchResults,
    TitleHit,
)
from app.modules.catalogue.service import now, ordered, visible_ids

THRESHOLD = 0.3
STRONG = 0.8
MAX_QUERY = 100
POPULAR_DAYS = 7
POPULAR_COUNT = 6


def folded(column: Any) -> ColumnElement[str]:
    return func.f_unaccent(func.lower(column))


def _score(text: ColumnElement[str], q: ColumnElement[str]) -> ColumnElement[float]:
    word = func.regexp_split_to_table(text, "[^a-z0-9]+").column_valued("w")
    word_prefix = exists(select(1).where(func.starts_with(word, q)))
    fuzzy = func.least(func.greatest(func.similarity(q, text), func.word_similarity(q, text)), 0.79)
    return cast(
        case(
            (text == q, 1.0),
            (func.starts_with(text, q), 0.95),
            (word_prefix, 0.9),
            (func.strpos(text, q) > 0, 0.8),
            else_=fuzzy,
        ),
        Float,
    )


def _candidate(text: ColumnElement[str], q: ColumnElement[str]) -> ColumnElement[bool]:
    return or_(text.op("%")(q), q.op("<%")(text), func.strpos(text, q) > 0)


async def search(db: AsyncSession, query: str, scope: Scope, limit: int) -> SearchResults:
    q_raw = re.sub(r"\s+", " ", query).strip()[:MAX_QUERY]
    if not q_raw:
        return SearchResults(query=q_raw, items=[], close_matches=False)
    # Typo tolerance for short words: trigram thresholds for this transaction only.
    await db.execute(select(func.set_config("pg_trgm.similarity_threshold", "0.3", True)))
    await db.execute(select(func.set_config("pg_trgm.word_similarity_threshold", "0.4", True)))
    q = folded(bindparam("q", q_raw))
    tsq = func.plainto_tsquery("simple", q)
    at = now()
    visible = visible_ids(scope, at).subquery()

    title_text = folded(Title.title)
    kicker_text = folded(func.coalesce(Artwork.kicker, ""))
    title_score = func.greatest(
        _score(title_text, q),
        case((Title.search_vector.op("@@")(tsq), 0.85), else_=0.0),
        _score(kicker_text, q) * 0.6,
    ).label("score")
    title_rows = (
        await db.execute(
            select(Title.id, title_score)
            .outerjoin(Artwork, Artwork.title_id == Title.id)
            .where(
                Title.id.in_(select(visible.c.id)),
                or_(
                    _candidate(title_text, q),
                    Title.search_vector.op("@@")(tsq),
                    _candidate(kicker_text, q),
                ),
            )
            .order_by(title_score.desc(), Title.id)
            .limit(50),
            {"q": q_raw},
        )
    ).all()
    scores: dict[str, float] = {tid: float(s) for tid, s in title_rows if s >= THRESHOLD}

    credited = exists().where(
        Credit.person_id == Person.id, Credit.title_id.in_(select(visible.c.id))
    )
    person_text = folded(Person.name)
    person_score = (_score(person_text, q) * 0.95).label("score")
    people = (
        await db.execute(
            select(Person.id, Person.slug, Person.name, person_score)
            .where(credited, _candidate(person_text, q))
            .order_by(person_score.desc(), Person.slug)
            .limit(20),
            {"q": q_raw},
        )
    ).all()
    people = [p for p in people if p.score >= THRESHOLD]

    known_for: dict[Any, list[str]] = {p.id: [] for p in people}
    strong_titles: dict[Any, list[str]] = {p.id: [] for p in people}
    if people:
        rows = (
            await db.execute(
                select(Credit.person_id, Title.id, Title.title)
                .join(Title, Title.id == Credit.title_id)
                .where(
                    Credit.person_id.in_(list(known_for)),
                    Title.id.in_(select(visible.c.id)),
                )
                .order_by(Credit.person_id, Title.popularity.desc())
            )
        ).all()
        seen: set[tuple[Any, str]] = set()
        for pid, tid, name in rows:
            if (pid, tid) in seen:
                continue
            seen.add((pid, tid))
            known_for[pid].append(name)
            strong_titles[pid].append(tid)

    hits: list[Any] = []
    for p in people:
        hits.append(
            PersonHit(
                person=NamedRef(slug=p.slug, name=p.name),
                known_for=known_for[p.id],
                score=round(float(p.score), 4),
            )
        )
        if p.score >= STRONG:
            for tid in strong_titles[p.id]:
                scores.setdefault(tid, float(p.score) - 0.01)

    for model, weight, make in (
        (Genre, 0.97, lambda s, n, sc: GenreHit(genre=NamedRef(slug=s, name=n), score=sc)),
        (Mood, 0.96, lambda s, n, sc: MoodHit(mood=NamedRef(slug=s, name=n), score=sc)),
    ):
        named = folded(model.name)
        score = (_score(named, q) * weight).label("score")
        for slug, name, sc in (
            await db.execute(select(model.slug, model.name, score), {"q": q_raw})
        ).all():
            if sc >= THRESHOLD:
                hits.append(make(slug, name, round(float(sc), 4)))

    titles = await ordered(db, list(scores), scope)
    hits += [TitleHit(title=t, score=round(scores[t.id], 4)) for t in titles]
    hits.sort(key=lambda h: (-h.score, h.type))
    strong = any(h.score >= STRONG for h in hits)
    return SearchResults(query=q_raw, items=hits[:limit], close_matches=bool(hits) and not strong)


# ---- Popular searches ----------------------------------------------------------------------
# Counted per territory and day by what people found, never by what they typed: a search whose
# best hit is strong counts that hit's name (a title, person, genre or mood), so no free text
# anyone typed is stored.


def _day_key(territory: str, day: datetime) -> str:
    return f"search:popular:{territory}:{day:%Y%m%d}"


def hit_name(hit: Any) -> str:
    match hit:
        case TitleHit():
            return hit.title.title
        case PersonHit():
            return hit.person.name
        case GenreHit():
            return hit.genre.name
        case _:
            return str(hit.mood.name)


async def count_search(redis: Redis, territory: str, results: SearchResults) -> None:
    if not results.items or results.items[0].score < STRONG:
        return
    key = _day_key(territory, datetime.now(UTC))
    try:
        async with redis.pipeline(transaction=False) as pipe:
            pipe.zincrby(key, 1, hit_name(results.items[0]))
            pipe.expire(key, (POPULAR_DAYS + 1) * 86400)
            await pipe.execute()
    except RedisError:
        return


async def popular(db: AsyncSession, redis: Redis, scope: Scope) -> PopularSearches:
    """The most-found names in this territory over the last week, topped up with the most
    popular titles available here."""
    today = datetime.now(UTC)
    names: list[str] = []
    try:
        keys = [
            _day_key(scope.territory, datetime.fromordinal(today.toordinal() - d))
            for d in range(POPULAR_DAYS)
        ]
        ranked: list[Any] = list(await redis.zunion(keys, withscores=True))
        names = [str(r[0]) for r in sorted(ranked, key=lambda r: -float(r[1]))][:POPULAR_COUNT]
    except RedisError:
        names = []
    if len(names) < POPULAR_COUNT:
        top = (
            await db.scalars(
                select(Title.title)
                .where(Title.id.in_(visible_ids(scope, now()).scalar_subquery()))
                .order_by(Title.popularity.desc(), Title.id)
                .limit(POPULAR_COUNT * 2)
            )
        ).all()
        names += [n for n in top if n not in names][: POPULAR_COUNT - len(names)]
    return PopularSearches(items=[PopularQuery(query=n) for n in names])
