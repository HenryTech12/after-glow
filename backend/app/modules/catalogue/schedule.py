"""Scheduled publishing: titles and episodes whose publish time has passed become published
(spec 8.16 "publish/schedule"; D-079 for episodes). Viewers already see them from that moment
(availability treats a passed publish time as live); this makes Studio show the status, and
invalidates cached answers."""

from datetime import UTC, datetime

from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Episode, Season, Title


async def publish_due(db: AsyncSession) -> list[str]:
    at = datetime.now(UTC)
    ids = list(
        (
            await db.scalars(
                update(Title)
                .where(Title.status == "scheduled", Title.publish_at <= at)
                .values(status="published", updated_at=at)
                .returning(Title.id)
            )
        ).all()
    )
    for title_id in ids:
        await record(
            db,
            actor=None,
            action="title.published_on_schedule",
            target_type="title",
            target_id=title_id,
        )
    return ids


async def publish_due_episodes(db: AsyncSession) -> list[tuple[str, str]]:
    """(title id, episode id) of each episode published now."""
    at = datetime.now(UTC)
    ids = list(
        (
            await db.scalars(
                update(Episode)
                .where(Episode.status == "scheduled", Episode.publish_at <= at)
                .values(status="published")
                .returning(Episode.id)
            )
        ).all()
    )
    if not ids:
        return []
    rows = (
        await db.execute(
            select(Season.title_id, Episode.id)
            .join(Season, Season.id == Episode.season_id)
            .where(Episode.id.in_(ids))
        )
    ).all()
    for title_id, episode_id in rows:
        await record(
            db,
            actor=None,
            action="episode.published_on_schedule",
            target_type="title",
            target_id=title_id,
            details={"episode": episode_id},
        )
    return [(t, e) for t, e in rows]


async def tick(sessionmaker: async_sessionmaker[AsyncSession], redis: Redis) -> dict[str, int]:
    async with sessionmaker() as db:
        published = await publish_due(db)
        episodes = await publish_due_episodes(db)
        await db.commit()
    if published or episodes:
        await invalidate(redis)
    return {"published": len(published), "episodes": len(episodes)}
