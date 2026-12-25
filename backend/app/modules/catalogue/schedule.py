"""Scheduled publishing: titles whose publish time has passed become published (spec 8.16
"publish/schedule"). Viewers already see them from that moment (availability treats a passed
publish time as live); this makes Studio show the status, and invalidates cached answers."""

from datetime import UTC, datetime

from redis.asyncio import Redis
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.audit.service import record
from app.modules.catalogue.cache import invalidate
from app.modules.catalogue.models import Title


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


async def tick(sessionmaker: async_sessionmaker[AsyncSession], redis: Redis) -> dict[str, int]:
    async with sessionmaker() as db:
        published = await publish_due(db)
        await db.commit()
    if published:
        await invalidate(redis)
    return {"published": len(published)}
