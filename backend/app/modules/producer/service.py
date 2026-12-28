"""Producer dashboard figures (D-090, D-091).

Live figures come from playback sessions and reaction counts, in aggregate only (no viewer is
ever named):
- plays: sessions started in the period;
- views: sessions that qualified in the period (D-090: 2 minutes of credited play, or 10% of a
  film shorter than 20 minutes);
- qualified watch time: the credited seconds of those qualified sessions;
- retention: per twentieth of the film, the share of views whose credited play covered it;
  completion is the share that covered the stretch from 90% to 95% (D-091);
- places: views by country and by city, cities with fewer than MIN_CITY_VIEWS grouped;
- scenes: the 10-second stretches with the most reactions in the period.
Days and the period follow the producer's time zone (Settings; Africa/Lagos by default).
Earnings stay empty until payments and payouts exist (P2, P3).

An account with demo figures (`python -m app.cli seed-demo-dashboard`) sees those instead,
and only those, labelled as demo: the two never mix."""

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import ColumnElement, Integer, Select, and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.models import Country, Episode, Season, Title
from app.modules.circles.models import ReactionHour
from app.modules.playback.models import PlaybackSession
from app.modules.playback.service import COMPLETION_BUCKET, RETENTION_BUCKETS
from app.modules.producer.models import DemoProducerDay, DemoProducerScene, DemoProducerTitle
from app.modules.producer.schemas import (
    DashboardCity,
    DashboardCountry,
    DashboardDay,
    DashboardEarnings,
    DashboardPlaces,
    DashboardScene,
    DashboardTitle,
    DashboardTotals,
    ProducerDashboard,
)
from app.modules.users.models import UserSettings

PERIODS = (7, 28, 90)
TOP_TITLES = 20
TOP_SCENES = 5
TOP_PLACES = 10
# A city is named only with at least this many views in the period, so a small audience can't
# be picked out; the rest are counted together (D-091).
MIN_CITY_VIEWS = 5
BIN_SECONDS = 10
DEFAULT_TIMEZONE = "Africa/Lagos"


@dataclass(frozen=True)
class Period:
    days: int
    timezone: str
    first: date
    today: date
    start: datetime
    end: datetime

    @classmethod
    def of(cls, days: int, timezone: str, now: datetime) -> "Period":
        zone = ZoneInfo(timezone)
        today = now.astimezone(zone).date()
        first = today - timedelta(days=days - 1)
        start = datetime.combine(first, time.min, tzinfo=zone).astimezone(UTC)
        end = datetime.combine(today + timedelta(days=1), time.min, tzinfo=zone).astimezone(UTC)
        return cls(days, timezone, first, today, start, end)

    def all_days(self) -> list[date]:
        return [self.first + timedelta(days=i) for i in range(self.days)]

    def holds(self, column: Any) -> ColumnElement[bool]:
        return and_(column >= self.start, column < self.end)


async def timezone_of(db: AsyncSession, user_id: uuid.UUID) -> str:
    """The producer's time zone from Settings, or Africa/Lagos (the launch market)."""
    zone = await db.scalar(select(UserSettings.timezone).where(UserSettings.user_id == user_id))
    try:
        ZoneInfo(zone or DEFAULT_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError):
        return DEFAULT_TIMEZONE
    return zone or DEFAULT_TIMEZONE


def _owned(owner: uuid.UUID | None) -> Select[str]:
    query = select(Title.id)
    return query if owner is None else query.where(Title.submitted_by == owner)


async def _episode_labels(db: AsyncSession, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    rows = await db.execute(
        select(Episode.id, Season.number, Episode.number)
        .join(Season, Season.id == Episode.season_id)
        .where(Episode.id.in_(ids))
    )
    return {e: f"S{s}E{n}" for e, s, n in rows.all()}


async def _country_names(db: AsyncSession, codes: set[str]) -> dict[str, str]:
    if not codes:
        return {}
    rows = await db.execute(select(Country.code, Country.name).where(Country.code.in_(codes)))
    return dict(rows.tuples().all())


async def _places(
    db: AsyncSession, countries: dict[str, int], cities: dict[tuple[str, str], int]
) -> DashboardPlaces:
    names = await _country_names(db, set(countries))
    named = sorted(
        ((c, n) for c, n in cities.items() if n >= MIN_CITY_VIEWS), key=lambda x: (-x[1], x[0])
    )
    shown = named[:TOP_PLACES]
    return DashboardPlaces(
        countries=[
            DashboardCountry(country=c, name=names.get(c, c), views=n)
            for c, n in sorted(countries.items(), key=lambda x: (-x[1], x[0]))[:TOP_PLACES]
            if n > 0
        ],
        cities=[DashboardCity(city=city, country=c, views=n) for (city, c), n in shown],
        other_city_views=sum(cities.values()) - sum(n for _, n in shown),
    )


def _shares(counts: list[int], measured: int) -> list[float]:
    if measured <= 0:
        return [0.0] * RETENTION_BUCKETS
    return [round(n / measured, 4) for n in counts]


async def has_demo(db: AsyncSession, user_id: uuid.UUID) -> bool:
    found = await db.scalar(
        select(DemoProducerDay.user_id).where(DemoProducerDay.user_id == user_id).limit(1)
    )
    return found is not None


async def live_dashboard(
    db: AsyncSession, owner: uuid.UUID | None, period: Period
) -> ProducerDashboard:
    titles = _owned(owner).scalar_subquery()
    mine = PlaybackSession.title_id.in_(titles)
    viewed = mine & period.holds(PlaybackSession.qualified_at)

    plays = dict(
        (
            await db.execute(
                select(PlaybackSession.title_id, func.count())
                .where(mine, period.holds(PlaybackSession.started_at))
                .group_by(PlaybackSession.title_id)
            )
        )
        .tuples()
        .all()
    )
    # Retention counts only sessions that know their cut's length (from migration 0016 on).
    measured = PlaybackSession.duration_sec.is_not(None)
    covered = [
        func.count().filter(measured, PlaybackSession.watched_mask.op("&")(1 << i) != 0)
        for i in range(RETENTION_BUCKETS)
    ]
    per_title: dict[str, tuple[int, float, int, list[int]]] = {}
    for row in (
        await db.execute(
            select(
                PlaybackSession.title_id,
                func.count(),
                func.sum(PlaybackSession.credited_seconds),
                func.count().filter(measured),
                *covered,
            )
            .where(viewed)
            .group_by(PlaybackSession.title_id)
        )
    ).all():
        t, views, seconds, known, *buckets = row
        per_title[t] = (int(views), float(seconds or 0), int(known), [int(b) for b in buckets])

    local_day = func.date(func.timezone(period.timezone, PlaybackSession.qualified_at))
    daily_rows = {
        d: (int(v), float(w or 0))
        for d, v, w in (
            await db.execute(
                select(local_day, func.count(), func.sum(PlaybackSession.credited_seconds))
                .where(viewed)
                .group_by(local_day)
            )
        ).all()
    }

    countries = {
        c: int(n)
        for c, n in (
            await db.execute(
                select(PlaybackSession.territory, func.count())
                .where(viewed)
                .group_by(PlaybackSession.territory)
            )
        ).all()
    }
    cities = {
        (str(city), str(c)): int(n)
        for city, c, n in (
            await db.execute(
                select(PlaybackSession.city, PlaybackSession.territory, func.count())
                .where(viewed, PlaybackSession.city.is_not(None))
                .group_by(PlaybackSession.city, PlaybackSession.territory)
            )
        ).all()
    }

    ids = set(plays) | set(per_title)
    names = (
        {t.id: t for t in (await db.scalars(select(Title).where(Title.id.in_(ids)))).all()}
        if ids
        else {}
    )
    rows: list[DashboardTitle] = []
    for t in ids:
        if t not in names:
            continue
        views, seconds, known, buckets = per_title.get(t, (0, 0.0, 0, [0] * RETENTION_BUCKETS))
        rows.append(
            DashboardTitle(
                title_id=t,
                title=names[t].title,
                status=names[t].status,
                plays=int(plays.get(t, 0)),
                views=views,
                watch_seconds=round(seconds, 1),
                completion_rate=(
                    round(buckets[COMPLETION_BUCKET] / known, 4) if known > 0 else None
                ),
                retention=_shares(buckets, known),
            )
        )
    rows.sort(key=lambda r: (-r.watch_seconds, -r.views, -r.plays, r.title))

    return ProducerDashboard(
        source="live",
        scope="all" if owner is None else "own",
        days=period.days,
        timezone=period.timezone,
        since=period.first.isoformat(),
        until=period.today.isoformat(),
        totals=DashboardTotals(
            plays=sum(int(v) for v in plays.values()),
            views=sum(v[0] for v in per_title.values()),
            watch_seconds=round(sum(v[1] for v in per_title.values()), 1),
        ),
        earnings=None,
        daily=[
            DashboardDay(
                day=d.isoformat(),
                views=daily_rows.get(d, (0, 0.0))[0],
                watch_seconds=round(daily_rows.get(d, (0, 0.0))[1], 1),
            )
            for d in period.all_days()
        ],
        titles=rows[:TOP_TITLES],
        places=await _places(db, countries, cities),
        scenes=await _live_scenes(db, titles, period),
    )


async def _live_scenes(db: AsyncSession, titles: Any, period: Period) -> list[DashboardScene]:
    """The busiest 10-second stretches of the producer's titles in the period (D-091)."""
    in_period = ReactionHour.title_id.in_(titles) & period.holds(ReactionHour.hour)
    total = func.sum(ReactionHour.count).label("total")
    busiest = (
        await db.execute(
            select(ReactionHour.title_id, ReactionHour.episode_key, ReactionHour.bin, total)
            .where(in_period)
            .group_by(ReactionHour.title_id, ReactionHour.episode_key, ReactionHour.bin)
            .order_by(total.desc(), ReactionHour.title_id, ReactionHour.bin)
            .limit(TOP_SCENES)
        )
    ).all()
    if not busiest:
        return []
    top: dict[tuple[str, str, int], tuple[int, str]] = {}
    for t, e, b, emoji, count in (
        await db.execute(
            select(
                ReactionHour.title_id,
                ReactionHour.episode_key,
                ReactionHour.bin,
                ReactionHour.emoji,
                func.sum(ReactionHour.count).cast(Integer),
            )
            .where(
                in_period,
                ReactionHour.title_id.in_({b[0] for b in busiest}),
                ReactionHour.bin.in_({b[2] for b in busiest}),
            )
            .group_by(
                ReactionHour.title_id,
                ReactionHour.episode_key,
                ReactionHour.bin,
                ReactionHour.emoji,
            )
        )
    ).all():
        key = (t, e, b)
        if key not in top or (count, emoji) > top[key]:
            top[key] = (count, emoji)
    labels = await _episode_labels(db, {b[1] for b in busiest if b[1]})
    scene_titles = {
        t.id: t.title
        for t in (
            await db.scalars(select(Title).where(Title.id.in_({b[0] for b in busiest})))
        ).all()
    }
    return [
        DashboardScene(
            title_id=t,
            title=scene_titles.get(t, t),
            episode_id=e or None,
            episode_label=labels.get(e) if e else None,
            start_sec=b * BIN_SECONDS,
            end_sec=(b + 1) * BIN_SECONDS,
            reactions=int(count),
            emoji=top.get((t, e, b), (0, ""))[1],
        )
        for t, e, b, count in busiest
    ]


async def demo_dashboard(db: AsyncSession, user_id: uuid.UUID, period: Period) -> ProducerDashboard:
    rows = (
        await db.execute(
            select(DemoProducerDay, Title.title, Title.status)
            .join(Title, Title.id == DemoProducerDay.title_id)
            .where(
                DemoProducerDay.user_id == user_id,
                DemoProducerDay.day.between(period.first, period.today),
            )
        )
    ).all()
    by_title: dict[str, list[float]] = defaultdict(lambda: [0, 0, 0.0])
    meta: dict[str, tuple[str, str]] = {}
    by_day: dict[date, list[float]] = defaultdict(lambda: [0, 0.0])
    earned = 0
    for d, name, status in rows:
        acc = by_title[d.title_id]
        acc[0] += d.plays
        acc[1] += d.views
        acc[2] += d.watch_seconds
        meta[d.title_id] = (name, status)
        by_day[d.day][0] += d.views
        by_day[d.day][1] += d.watch_seconds
        earned += d.earnings_kobo
    shape = {
        s.title_id: s
        for s in (
            await db.scalars(select(DemoProducerTitle).where(DemoProducerTitle.user_id == user_id))
        ).all()
    }
    countries: dict[str, int] = defaultdict(int)
    cities: dict[tuple[str, str], int] = defaultdict(int)
    titles: list[DashboardTitle] = []
    for t, a in by_title.items():
        s = shape.get(t)
        views = int(a[1])
        for place in s.places if s else []:
            n = round(views * float(place["share"]))
            countries[str(place["country"])] += n
            if place.get("city"):
                cities[(str(place["city"]), str(place["country"]))] += n
        titles.append(
            DashboardTitle(
                title_id=t,
                title=meta[t][0],
                status=meta[t][1],
                plays=int(a[0]),
                views=views,
                watch_seconds=round(a[2], 1),
                completion_rate=s.completion_rate if s and views else None,
                retention=list(s.retention) if s and views else [0.0] * RETENTION_BUCKETS,
            )
        )
    titles.sort(key=lambda r: (-r.watch_seconds, r.title))
    total = func.sum(DemoProducerScene.reactions).label("total")
    scene_rows = (
        await db.execute(
            select(
                DemoProducerScene.title_id,
                DemoProducerScene.start_sec,
                DemoProducerScene.emoji,
                Title.title,
                total,
            )
            .join(Title, Title.id == DemoProducerScene.title_id)
            .where(
                DemoProducerScene.user_id == user_id,
                DemoProducerScene.day.between(period.first, period.today),
            )
            .group_by(
                DemoProducerScene.title_id,
                DemoProducerScene.start_sec,
                DemoProducerScene.emoji,
                Title.title,
            )
            .order_by(total.desc(), DemoProducerScene.title_id, DemoProducerScene.start_sec)
            .limit(TOP_SCENES)
        )
    ).all()
    return ProducerDashboard(
        source="demo",
        scope="own",
        days=period.days,
        timezone=period.timezone,
        since=period.first.isoformat(),
        until=period.today.isoformat(),
        totals=DashboardTotals(
            plays=sum(t.plays for t in titles),
            views=sum(t.views for t in titles),
            watch_seconds=round(sum(t.watch_seconds for t in titles), 1),
        ),
        earnings=DashboardEarnings(amount_kobo=earned),
        daily=[
            DashboardDay(
                day=d.isoformat(),
                views=int(by_day[d][0]) if d in by_day else 0,
                watch_seconds=round(by_day[d][1], 1) if d in by_day else 0.0,
            )
            for d in period.all_days()
        ],
        titles=titles[:TOP_TITLES],
        places=await _places(db, dict(countries), dict(cities)),
        scenes=[
            DashboardScene(
                title_id=t,
                title=name,
                episode_id=None,
                episode_label=None,
                start_sec=start,
                end_sec=start + BIN_SECONDS,
                reactions=int(n),
                emoji=emoji,
            )
            for t, start, emoji, name, n in scene_rows
        ],
    )
