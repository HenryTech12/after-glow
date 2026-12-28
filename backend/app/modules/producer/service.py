"""Producer dashboard figures (D-090).

Live figures come from playback sessions and reaction bins, in aggregate only (no viewer is
ever named):
- plays: sessions started in the period;
- views: sessions that qualified in the period (D-090: 2 minutes of credited play, or 10% of a
  film shorter than 20 minutes);
- qualified watch time: the credited seconds of those qualified sessions;
- scenes: the 10-second stretches with the most reactions, all time.
Earnings stay empty until payments and payouts exist (P2, P3).

An account with demo figures (`python -m app.cli seed-demo-dashboard`) sees those instead,
and only those, labelled as demo: the two never mix."""

import uuid
from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalogue.models import Episode, Season, Title
from app.modules.circles.models import ReactionBin
from app.modules.playback.models import PlaybackSession
from app.modules.producer.models import DemoProducerDay, DemoProducerScene
from app.modules.producer.schemas import (
    DashboardDay,
    DashboardEarnings,
    DashboardScene,
    DashboardTitle,
    DashboardTotals,
    ProducerDashboard,
)

PERIODS = (7, 28, 90)
TOP_TITLES = 20
TOP_SCENES = 5
BIN_SECONDS = 10


def _period(days: int, today: date) -> tuple[date, datetime, datetime]:
    first = today - timedelta(days=days - 1)
    start = datetime.combine(first, time.min, tzinfo=UTC)
    end = datetime.combine(today + timedelta(days=1), time.min, tzinfo=UTC)
    return first, start, end


def _days(first: date, count: int) -> list[date]:
    return [first + timedelta(days=i) for i in range(count)]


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


async def has_demo(db: AsyncSession, user_id: uuid.UUID) -> bool:
    found = await db.scalar(
        select(DemoProducerDay.user_id).where(DemoProducerDay.user_id == user_id).limit(1)
    )
    return found is not None


async def live_dashboard(
    db: AsyncSession, owner: uuid.UUID | None, days: int, today: date
) -> ProducerDashboard:
    first, start, end = _period(days, today)
    titles = _owned(owner).scalar_subquery()
    started = PlaybackSession.started_at.between(start, end - timedelta(microseconds=1))
    qualified = PlaybackSession.qualified_at.between(start, end - timedelta(microseconds=1))

    plays = dict(
        (
            await db.execute(
                select(PlaybackSession.title_id, func.count())
                .where(PlaybackSession.title_id.in_(titles), started)
                .group_by(PlaybackSession.title_id)
            )
        )
        .tuples()
        .all()
    )
    per_title: dict[str, tuple[int, float]] = {
        t: (int(v), float(w or 0))
        for t, v, w in (
            await db.execute(
                select(
                    PlaybackSession.title_id,
                    func.count(),
                    func.sum(PlaybackSession.credited_seconds),
                )
                .where(PlaybackSession.title_id.in_(titles), qualified)
                .group_by(PlaybackSession.title_id)
            )
        ).all()
    }
    day = func.date(func.timezone("UTC", PlaybackSession.qualified_at))
    daily_rows = {
        d: (int(v), float(w or 0))
        for d, v, w in (
            await db.execute(
                select(day, func.count(), func.sum(PlaybackSession.credited_seconds))
                .where(PlaybackSession.title_id.in_(titles), qualified)
                .group_by(day)
            )
        ).all()
    }
    ids = set(plays) | set(per_title)
    names = (
        {t.id: t for t in (await db.scalars(select(Title).where(Title.id.in_(ids)))).all()}
        if ids
        else {}
    )
    rows = [
        DashboardTitle(
            title_id=t,
            title=names[t].title,
            status=names[t].status,
            plays=int(plays.get(t, 0)),
            views=per_title.get(t, (0, 0.0))[0],
            watch_seconds=round(per_title.get(t, (0, 0.0))[1], 1),
        )
        for t in ids
        if t in names
    ]
    rows.sort(key=lambda r: (-r.watch_seconds, -r.views, -r.plays, r.title))

    # Reactions: the busiest 10-second stretches of the producer's titles, all time.
    total = func.sum(ReactionBin.count).label("total")
    busiest = (
        await db.execute(
            select(ReactionBin.title_id, ReactionBin.episode_key, ReactionBin.bin, total)
            .where(ReactionBin.title_id.in_(titles))
            .group_by(ReactionBin.title_id, ReactionBin.episode_key, ReactionBin.bin)
            .order_by(total.desc(), ReactionBin.title_id, ReactionBin.bin)
            .limit(TOP_SCENES)
        )
    ).all()
    scenes: list[DashboardScene] = []
    if busiest:
        emoji_rows = (
            await db.execute(
                select(
                    ReactionBin.title_id,
                    ReactionBin.episode_key,
                    ReactionBin.bin,
                    ReactionBin.emoji,
                    ReactionBin.count,
                ).where(
                    ReactionBin.title_id.in_({b[0] for b in busiest}),
                    ReactionBin.bin.in_({b[2] for b in busiest}),
                )
            )
        ).all()
        top: dict[tuple[str, str, int], tuple[int, str]] = {}
        for t, e, b, emoji, count in emoji_rows:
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
        for t, e, b, count in busiest:
            scenes.append(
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
            )

    return ProducerDashboard(
        source="live",
        scope="all" if owner is None else "own",
        days=days,
        since=first.isoformat(),
        until=today.isoformat(),
        totals=DashboardTotals(
            plays=sum(int(v) for v in plays.values()),
            views=sum(v for v, _ in per_title.values()),
            watch_seconds=round(sum(w for _, w in per_title.values()), 1),
        ),
        earnings=None,
        daily=[
            DashboardDay(
                day=d.isoformat(),
                views=daily_rows.get(d, (0, 0.0))[0],
                watch_seconds=round(daily_rows.get(d, (0, 0.0))[1], 1),
            )
            for d in _days(first, days)
        ],
        titles=rows[:TOP_TITLES],
        scenes=scenes,
    )


async def demo_dashboard(
    db: AsyncSession, user_id: uuid.UUID, days: int, today: date
) -> ProducerDashboard:
    first, _, _ = _period(days, today)
    rows = (
        await db.execute(
            select(DemoProducerDay, Title.title, Title.status)
            .join(Title, Title.id == DemoProducerDay.title_id)
            .where(
                DemoProducerDay.user_id == user_id,
                DemoProducerDay.day.between(first, today),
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
    titles = sorted(
        (
            DashboardTitle(
                title_id=t,
                title=meta[t][0],
                status=meta[t][1],
                plays=int(a[0]),
                views=int(a[1]),
                watch_seconds=round(a[2], 1),
            )
            for t, a in by_title.items()
        ),
        key=lambda r: (-r.watch_seconds, r.title),
    )
    scene_rows = (
        await db.execute(
            select(DemoProducerScene, Title.title)
            .join(Title, Title.id == DemoProducerScene.title_id)
            .where(DemoProducerScene.user_id == user_id)
            .order_by(DemoProducerScene.reactions.desc(), DemoProducerScene.title_id)
            .limit(TOP_SCENES)
        )
    ).all()
    return ProducerDashboard(
        source="demo",
        scope="own",
        days=days,
        since=first.isoformat(),
        until=today.isoformat(),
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
            for d in _days(first, days)
        ],
        titles=titles[:TOP_TITLES],
        scenes=[
            DashboardScene(
                title_id=s.title_id,
                title=name,
                episode_id=None,
                episode_label=None,
                start_sec=s.start_sec,
                end_sec=s.start_sec + BIN_SECONDS,
                reactions=s.reactions,
                emoji=s.emoji,
            )
            for s, name in scene_rows
        ],
    )
