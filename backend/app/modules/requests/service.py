"""Film requests (D3, D-092).

Viewers with an account ask for a film: by name ("text"), or a catalogue title they can't watch
where they are ("title"). Requests for the same film share a demand key, and the Studio sees
them as one group: how many, from which countries, the latest notes, never who asked. An editor
links a group to a catalogue title (or declines it with a reason everyone in it sees). Each
minute the arrivals check marks every linked request whose title is now watchable under the
territory and age ceiling it was made with, and notifies its requester once.
"""

import re
import unicodedata
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from redis.asyncio import Redis
from sqlalchemy import String, column, delete, func, select, update, values
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.modules.audit.service import record
from app.modules.catalogue import availability as rule
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Licence, Title
from app.modules.catalogue.service import facts, find_title
from app.modules.circles import filters, words
from app.modules.email.service import Enqueue
from app.modules.notifications.service import Notice, send
from app.modules.requests.models import FilmRequest
from app.modules.requests.schemas import (
    DemandCountry,
    DemandDashboard,
    DemandGroup,
    DemandTitle,
    DemandTotals,
    FilmRequestIn,
    FilmRequestOut,
    RequestedTitle,
)

REQUEST_LIMIT = Limit("film-request", 20, 24 * 60 * 60)
MY_LIMIT = 100
GROUP_LIMIT = 50
# Groups read before sorting and filtering by status.
GROUP_SCAN = 2_000
NOTES_SHOWN = 3
COUNTRIES_SHOWN = 5
SUGGESTIONS = 3
SUGGEST_SIMILARITY = 0.35
PERIODS = (7, 28, 90)
_ARTICLE = re.compile(r"^(the|a|an) ")


def demand_key(text: str) -> str:
    """The same film however it is typed: case, accents, punctuation, spacing and a leading
    article ignored; digits kept ("2 Weeks in Lagos")."""
    folded = unicodedata.normalize("NFKD", text)
    plain = "".join(c for c in folded if not unicodedata.combining(c)).lower()
    words_only = " ".join(re.sub(r"[^a-z0-9]+", " ", plain).split())
    return _ARTICLE.sub("", words_only)[:120] or words_only[:120]


def _iso(at: datetime | None) -> str | None:
    return None if at is None else at.astimezone(UTC).isoformat().replace("+00:00", "Z")


async def _out(db: AsyncSession, rows: list[FilmRequest]) -> list[FilmRequestOut]:
    arrived = {r.title_id for r in rows if r.status == "arrived" and r.title_id}
    titles = (
        {t.id: t for t in (await db.scalars(select(Title).where(Title.id.in_(arrived)))).all()}
        if arrived
        else {}
    )
    out = []
    for r in rows:
        shown = titles.get(r.title_id or "") if r.status == "arrived" else None
        out.append(
            FilmRequestOut(
                id=str(r.id),
                kind="title" if r.kind == "title" else "text",
                title_text=r.title_text,
                year=r.year,
                note=r.note,
                status=r.status,
                decline_reason=r.decline_reason if r.status == "declined" else "",
                title=(
                    RequestedTitle(id=shown.id, slug=shown.slug, title=shown.title)
                    if shown
                    else None
                ),
                created_at=_iso(r.created_at) or "",
                arrived_at=_iso(r.arrived_at),
            )
        )
    return out


async def _refused(db: AsyncSession, redis: Redis, settings: Settings, text: str) -> None:
    if not text:
        return
    managed = await words.current(db, redis, settings)
    if filters.LINK.search(text):
        raise AppError("REQUEST_FILTERED", "Leave links out of requests.", 422)
    if filters.matches(text, managed.words, managed.phrases):
        raise AppError("REQUEST_FILTERED", "That request breaks the community rules.", 422)


async def create(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    user_id: uuid.UUID,
    scope: Scope,
    body: FilmRequestIn,
) -> tuple[FilmRequestOut, bool]:
    """The request, and whether it is new (a repeat returns the one already made)."""
    note = " ".join(body.note.split())
    now = datetime.now(UTC)
    if body.title_id:
        title = await find_title(db, body.title_id)
        why = (
            rule.problem(await facts(db, title, scope.territory), scope, now)
            if title
            else rule.NOT_FOUND
        )
        if title is None or why == rule.NOT_FOUND:
            raise AppError("TITLE_NOT_FOUND", "We could not find that title.", 404)
        if why is None:
            raise AppError(
                "REQUEST_ALREADY_AVAILABLE",
                f"{title.title} is already here.",
                409,
                details={"slug": title.slug, "title": title.title},
            )
        if why == rule.AGE_RESTRICTED:
            raise AppError("REQUEST_NOT_ALLOWED", "This title isn’t for this profile.", 403)
        key, text, kind = f"title:{title.id}", title.title, "title"
        inherited: tuple[str, str | None, str] = ("linked", title.id, "")
    else:
        text = " ".join((body.title_text or "").split())
        await _refused(db, redis, settings, text)
        key, kind = demand_key(text), "text"
        if len(key) < 2:
            raise AppError("VALIDATION_ERROR", "Give the film's name.", 422)
        here = (
            await db.execute(
                select(Title.slug, Title.title)
                .join(Licence, Licence.title_id == Title.id)
                .where(func.lower(Title.title) == text.lower(), rule.available(scope, now))
                .limit(1)
            )
        ).first()
        if here is not None:
            raise AppError(
                "REQUEST_ALREADY_AVAILABLE",
                f"{here.title} is already here.",
                409,
                details={"slug": here.slug, "title": here.title},
            )
        # A group the Studio has linked or declined already: new requests join it as it is.
        group = (
            await db.execute(
                select(FilmRequest.status, FilmRequest.title_id, FilmRequest.decline_reason)
                .where(
                    FilmRequest.demand_key == key,
                    FilmRequest.status.in_(("linked", "arrived", "declined")),
                )
                .order_by(FilmRequest.created_at.desc())
                .limit(1)
            )
        ).first()
        inherited = (
            (
                "linked" if group.status == "arrived" else group.status,
                group.title_id,
                group.decline_reason,
            )
            if group is not None
            else ("open", None, "")
        )
    await _refused(db, redis, settings, note)
    existing = await db.scalar(
        select(FilmRequest).where(FilmRequest.user_id == user_id, FilmRequest.demand_key == key)
    )
    if existing is not None:
        return (await _out(db, [existing]))[0], False
    await enforce(
        redis, REQUEST_LIMIT, str(user_id), "That's a lot of requests today. Try tomorrow."
    )
    status, title_id, reason = inherited
    row = FilmRequest(
        user_id=user_id,
        kind=kind,
        title_text=text[:120],
        demand_key=key,
        year=body.year,
        note=note,
        territory=scope.territory,
        ceiling=scope.ceiling,
        title_id=title_id,
        status=status,
        decline_reason=reason,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return (await _out(db, [row]))[0], True


async def mine(db: AsyncSession, user_id: uuid.UUID, title_id: str | None) -> list[FilmRequestOut]:
    query = select(FilmRequest).where(FilmRequest.user_id == user_id)
    if title_id:
        query = query.where(FilmRequest.demand_key == f"title:{title_id}")
    rows = (await db.scalars(query.order_by(FilmRequest.created_at.desc()).limit(MY_LIMIT))).all()
    return await _out(db, list(rows))


async def withdraw(db: AsyncSession, user_id: uuid.UUID, request_id: uuid.UUID) -> None:
    gone = await db.execute(
        delete(FilmRequest)
        .where(FilmRequest.id == request_id, FilmRequest.user_id == user_id)
        .returning(FilmRequest.id)
    )
    if gone.scalar_one_or_none() is None:
        raise AppError("REQUEST_NOT_FOUND", "That request is not yours or no longer exists.", 404)
    await db.commit()


# ---- Arrivals ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Arrival:
    request_id: uuid.UUID
    user_id: uuid.UUID
    slug: str
    title: str


async def arrivals(
    db: AsyncSession, settings: Settings, enqueue: Enqueue, now: datetime | None = None
) -> int:
    """Marks linked requests whose title is now watchable for them, and notifies each requester
    once (the notice key is the request). Returns how many arrived. Commits."""
    at = now or datetime.now(UTC)
    combos = (
        await db.execute(
            select(FilmRequest.territory, FilmRequest.ceiling)
            .where(FilmRequest.status == "linked", FilmRequest.title_id.is_not(None))
            .distinct()
        )
    ).all()
    found: list[Arrival] = []
    for territory, ceiling in combos:
        scope = Scope(territory=territory, ceiling=ceiling)
        same_ceiling = (
            FilmRequest.ceiling.is_(None) if ceiling is None else FilmRequest.ceiling == ceiling
        )
        rows = (
            await db.execute(
                select(FilmRequest.id, FilmRequest.user_id, Title.slug, Title.title)
                .join(Title, Title.id == FilmRequest.title_id)
                .join(Licence, Licence.title_id == Title.id)
                .where(
                    FilmRequest.status == "linked",
                    FilmRequest.territory == territory,
                    same_ceiling,
                    rule.available(scope, at),
                )
            )
        ).all()
        found += [Arrival(r.id, r.user_id, r.slug, r.title) for r in rows]
    if not found:
        return 0
    await db.execute(
        update(FilmRequest)
        .where(FilmRequest.id.in_([a.request_id for a in found]), FilmRequest.status == "linked")
        .values(status="arrived", arrived_at=at)
    )
    await send(
        db,
        settings,
        enqueue,
        [
            Notice(
                user_id=a.user_id,
                kind="request_arrived",
                key=f"request:{a.request_id}",
                title=f"{a.title} is here",
                body=f"The film you asked for is now on {settings.brand_name}. Enjoy the show.",
                href=f"/title/{a.slug}",
                email="request_arrived",
                context={"title": a.title},
                priority="bulk",
            )
            for a in found
        ],
        at,
    )
    return len(found)


# ---- Studio demand -----------------------------------------------------------------------------


def _group_status(linked: bool, declined: bool) -> str:
    return "linked" if linked else "declined" if declined else "open"


async def dashboard(
    db: AsyncSession, days: int | None, status: str | None, q: str
) -> DemandDashboard:
    since = datetime.now(UTC) - timedelta(days=days) if days else None
    in_period = (
        func.count().filter(FilmRequest.created_at >= since) if since else func.count()
    ).label("in_period")
    query = select(
        FilmRequest.demand_key,
        func.count().label("requests"),
        in_period,
        func.count().filter(FilmRequest.status == "arrived").label("arrived"),
        func.min(FilmRequest.created_at).label("first_at"),
        func.max(FilmRequest.created_at).label("last_at"),
        func.max(FilmRequest.kind).label("kind"),
        func.max(FilmRequest.title_id).label("title_id"),
        func.bool_or(FilmRequest.status.in_(("linked", "arrived"))).label("linked"),
        func.bool_or(FilmRequest.status == "declined").label("declined"),
        func.max(FilmRequest.decline_reason).label("reason"),
        func.array_agg(func.distinct(FilmRequest.year)).label("years"),
        (func.array_agg(FilmRequest.title_text, order_by=FilmRequest.created_at.desc())[1]).label(
            "label"
        ),
    ).group_by(FilmRequest.demand_key)
    term = q.strip()
    if term:
        query = query.having(
            func.bool_or(FilmRequest.title_text.ilike(f"%{_escape(term)}%", escape="\\"))
        )
    rows = (
        await db.execute(query.order_by(func.max(FilmRequest.created_at).desc()).limit(GROUP_SCAN))
    ).all()

    totals = DemandTotals(
        requests=sum(r.requests for r in rows),
        in_period=sum(r.in_period for r in rows),
        groups=len(rows),
        open=sum(1 for r in rows if _group_status(r.linked, r.declined) == "open"),
        linked=sum(1 for r in rows if _group_status(r.linked, r.declined) == "linked"),
        declined=sum(1 for r in rows if _group_status(r.linked, r.declined) == "declined"),
        arrived=sum(r.arrived for r in rows),
    )
    chosen = [
        r
        for r in rows
        if (status is None or _group_status(r.linked, r.declined) == status)
        and (since is None or r.in_period > 0)
    ]
    chosen.sort(key=lambda r: (-r.in_period, -r.requests, r.label))
    chosen = chosen[:GROUP_LIMIT]
    keys = [r.demand_key for r in chosen]

    countries: dict[str, list[DemandCountry]] = defaultdict(list)
    notes: dict[str, list[str]] = defaultdict(list)
    titles: dict[str, DemandTitle] = {}
    suggestions: dict[str, list[DemandTitle]] = defaultdict(list)
    if keys:
        for key, country, n in (
            await db.execute(
                select(FilmRequest.demand_key, FilmRequest.territory, func.count())
                .where(FilmRequest.demand_key.in_(keys))
                .group_by(FilmRequest.demand_key, FilmRequest.territory)
                .order_by(func.count().desc(), FilmRequest.territory)
            )
        ).all():
            if len(countries[key]) < COUNTRIES_SHOWN:
                countries[key].append(DemandCountry(country=country, requests=int(n)))
        for key, note in (
            await db.execute(
                select(FilmRequest.demand_key, FilmRequest.note)
                .where(FilmRequest.demand_key.in_(keys), FilmRequest.note != "")
                .order_by(FilmRequest.created_at.desc())
            )
        ).all():
            if len(notes[key]) < NOTES_SHOWN:
                notes[key].append(note)
        linked_ids = {r.title_id for r in chosen if r.title_id}
        if linked_ids:
            titles = {
                t.id: DemandTitle(id=t.id, slug=t.slug, title=t.title, status=t.status)
                for t in (await db.scalars(select(Title).where(Title.id.in_(linked_ids)))).all()
            }
        unmatched = [(r.demand_key, r.label) for r in chosen if not r.linked and r.kind == "text"]
        if unmatched:
            groups = values(column("key", String), column("label", String), name="demand").data(
                unmatched
            )
            similarity = func.similarity(func.lower(Title.title), func.lower(groups.c.label))
            for key, t_id, slug, name, t_status, _ in (
                await db.execute(
                    select(
                        groups.c.key, Title.id, Title.slug, Title.title, Title.status, similarity
                    )
                    .where(similarity >= SUGGEST_SIMILARITY)
                    .order_by(groups.c.key, similarity.desc(), Title.title)
                )
            ).all():
                if len(suggestions[key]) < SUGGESTIONS:
                    suggestions[key].append(
                        DemandTitle(id=t_id, slug=slug, title=name, status=t_status)
                    )

    return DemandDashboard(
        days=days,
        totals=totals,
        groups=[
            DemandGroup(
                key=r.demand_key,
                label=r.label,
                kind="title" if r.kind == "title" else "text",
                status=_group_status(r.linked, r.declined),
                decline_reason=r.reason if not r.linked and r.declined else "",
                requests=int(r.requests),
                in_period=int(r.in_period),
                arrived=int(r.arrived),
                first_at=_iso(r.first_at) or "",
                last_at=_iso(r.last_at) or "",
                years=sorted(y for y in (r.years or []) if y is not None),
                countries=countries[r.demand_key],
                notes=notes[r.demand_key],
                title=titles.get(r.title_id) if r.linked and r.title_id else None,
                suggestions=suggestions[r.demand_key],
            )
            for r in chosen
        ],
    )


def _escape(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def _group(db: AsyncSession, key: str) -> list[FilmRequest]:
    rows = list((await db.scalars(select(FilmRequest).where(FilmRequest.demand_key == key))).all())
    if not rows:
        raise AppError("REQUEST_GROUP_NOT_FOUND", "No requests for that film.", 404)
    return rows


async def link(db: AsyncSession, actor: uuid.UUID, key: str, title_id: str) -> int:
    rows = await _group(db, key)
    if key.startswith("title:"):
        raise AppError(
            "VALIDATION_ERROR", "Requests for a catalogue title are linked to it already.", 422
        )
    title = await find_title(db, title_id)
    if title is None:
        raise AppError("TITLE_NOT_FOUND", "We could not find that title.", 404)
    changed = await db.execute(
        update(FilmRequest)
        .where(FilmRequest.demand_key == key, FilmRequest.status != "arrived")
        .values(status="linked", title_id=title.id, decline_reason="")
        .returning(FilmRequest.id)
    )
    n = len(changed.all())
    await record(
        db,
        actor=actor,
        action="requests.linked",
        target_type="title",
        target_id=title.id,
        details={"key": key, "requests": n, "of": len(rows)},
    )
    await db.commit()
    return n


async def decline(db: AsyncSession, actor: uuid.UUID, key: str, reason: str) -> int:
    await _group(db, key)
    text = " ".join(reason.split())
    changed = await db.execute(
        update(FilmRequest)
        .where(FilmRequest.demand_key == key, FilmRequest.status != "arrived")
        .values(
            status="declined",
            decline_reason=text[:200],
            title_id=None if not key.startswith("title:") else FilmRequest.title_id,
        )
        .returning(FilmRequest.id)
    )
    n = len(changed.all())
    await record(
        db,
        actor=actor,
        action="requests.declined",
        target_type="film_request",
        target_id=None,
        details={"key": key, "requests": n, "reason": text[:200]},
    )
    await db.commit()
    return n


async def reopen(db: AsyncSession, actor: uuid.UUID, key: str) -> int:
    await _group(db, key)
    by_title = key.startswith("title:")
    changed = await db.execute(
        update(FilmRequest)
        .where(FilmRequest.demand_key == key, FilmRequest.status != "arrived")
        .values(
            status="linked" if by_title else "open",
            decline_reason="",
            title_id=FilmRequest.title_id if by_title else None,
        )
        .returning(FilmRequest.id)
    )
    n = len(changed.all())
    await record(
        db,
        actor=actor,
        action="requests.reopened",
        target_type="film_request",
        target_id=None,
        details={"key": key, "requests": n},
    )
    await db.commit()
    return n
