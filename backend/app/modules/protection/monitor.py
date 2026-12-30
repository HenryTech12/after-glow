"""The daily YouTube search for suspected copies (D-126).

Each day, within YOUTUBE_DAILY_SEARCHES (100 quota units each), the published titles searched
longest ago are looked up by name. A result is a suspect when its title contains the title's
name, it is long enough to be the film (or an episode) rather than a trailer or a clip, and it
isn't on one of our own channels. Suspects wait in the Studio for review: staff dismiss them or
open a takedown case. Nothing is reported to YouTube automatically.
"""

import logging
import re
import uuid
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import func, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.integrations.youtube import QuotaExceeded, Video, YouTube, YouTubeError
from app.modules.audit.service import record
from app.modules.catalogue.models import Title
from app.modules.catalogue.service import decode_cursor, encode_cursor
from app.modules.protection import takedowns
from app.modules.protection.models import MonitorHit, MonitorState
from app.modules.protection.schemas import MonitorHitOut, MonitorPage, MonitorStatusOut

logger = logging.getLogger(__name__)
# The quota resets at midnight Pacific time: so does our count.
QUOTA_ZONE = ZoneInfo("America/Los_Angeles")
LAST_RUN_KEY = "protection:monitor:last_run"


def _day_key(at: datetime) -> str:
    return f"protection:monitor:searches:{at.astimezone(QUOTA_ZONE).date().isoformat()}"


def _words(text: str) -> str:
    return " ".join(re.sub(r"[^\w]+", " ", text.lower()).split())


def matches(name: str, video_title: str) -> bool:
    """The title's name appears in the video's title as whole words, any case or punctuation."""
    want = _words(name)
    return bool(want) and f" {want} " in f" {_words(video_title)} "


def minimum_seconds(title: Title) -> int:
    """Long enough to be a copy: 40 % of a film's runtime and at least 20 minutes; at least
    15 minutes for a series episode."""
    if title.kind == "series":
        return 15 * 60
    return max(20 * 60, int(title.runtime_min * 60 * 0.4))


def _length(seconds: int) -> str:
    h, m = divmod(round(seconds / 60), 60)
    return f"{h} h {m} min" if h else f"{m} min"


def query_for(title: Title) -> str:
    return f'"{title.title}" ' + ("full episode" if title.kind == "series" else "full movie")


async def searched_today(redis: Redis, at: datetime) -> int:
    return int(await redis.get(_day_key(at)) or 0)


async def status(
    db: AsyncSession, redis: Redis, settings: Settings, at: datetime
) -> MonitorStatusOut:
    raw = await redis.get(LAST_RUN_KEY)
    never = await db.scalar(
        select(func.count())
        .select_from(Title)
        .outerjoin(MonitorState, MonitorState.title_id == Title.id)
        .where(Title.status == "published", MonitorState.title_id.is_(None))
    )
    return MonitorStatusOut(
        enabled=bool(settings.youtube_api_key),
        searches_per_day=settings.youtube_daily_searches,
        searched_today=await searched_today(redis, at),
        last_run_at=datetime.fromisoformat(raw.decode() if isinstance(raw, bytes) else raw)
        if raw
        else None,
        titles_never_searched=int(never or 0),
    )


async def _suspects(
    yt: YouTube, title: Title, found: list[Video], own: set[str]
) -> list[tuple[Video, int]]:
    named = [v for v in found if v.channel_id not in own and matches(title.title, v.title)]
    if not named:
        return []
    lengths = await yt.durations([v.id for v in named])
    floor = minimum_seconds(title)
    return [(v, lengths[v.id]) for v in named if lengths.get(v.id, 0) >= floor]


async def run(
    db: AsyncSession, redis: Redis, settings: Settings, yt: YouTube | None, at: datetime
) -> dict[str, int | str]:
    if yt is None:
        return {"skipped": "YOUTUBE_API_KEY is not set"}
    key = _day_key(at)
    budget = settings.youtube_daily_searches - await searched_today(redis, at)
    if budget <= 0:
        return {"searched": 0, "new_hits": 0}
    titles = list(
        (
            await db.scalars(
                select(Title)
                .outerjoin(MonitorState, MonitorState.title_id == Title.id)
                .where(Title.status == "published")
                .order_by(MonitorState.last_searched_at.asc().nulls_first(), Title.id)
                .limit(budget)
            )
        ).all()
    )
    own = set(settings.youtube_own_channel_ids)
    searched = new_hits = 0
    for title in titles:
        # Counted before the call: a search that fails still spent its units.
        await redis.incr(key)
        await redis.expire(key, 2 * 24 * 3600)
        try:
            found = await yt.search(query_for(title))
            suspects = await _suspects(yt, title, found, own)
        except QuotaExceeded:
            logger.warning("youtube_quota_exceeded", extra={"searched": searched})
            await redis.set(key, settings.youtube_daily_searches, ex=2 * 24 * 3600)
            break
        except YouTubeError as exc:
            logger.warning("youtube_search_failed", extra={"title_id": title.id, "error": str(exc)})
            continue
        searched += 1
        for video, seconds in suspects:
            runtime = f"{title.runtime_min} min" if title.kind != "series" else "an episode"
            result = await db.execute(
                insert(MonitorHit)
                .values(
                    title_id=title.id,
                    video_id=video.id,
                    url=f"https://www.youtube.com/watch?v={video.id}",
                    video_title=video.title,
                    channel_id=video.channel_id,
                    channel_title=video.channel_title,
                    published_at=video.published_at,
                    duration_sec=seconds,
                    reason=f"Name matches; {_length(seconds)} long (the title runs {runtime})"[
                        :200
                    ],
                    status="new",
                    found_at=at,
                )
                .on_conflict_do_nothing(constraint="uq_monitor_hits_title_video")
            )
            new_hits += int(getattr(result, "rowcount", 0) or 0)
        await db.execute(
            insert(MonitorState)
            .values(title_id=title.id, last_searched_at=at)
            .on_conflict_do_update(
                index_elements=[MonitorState.title_id], set_={"last_searched_at": at}
            )
        )
        await db.commit()
    await redis.set(LAST_RUN_KEY, at.astimezone(UTC).isoformat())
    logger.info("youtube_monitor_run", extra={"searched": searched, "new_hits": new_hits})
    return {"searched": searched, "new_hits": new_hits}


def hit_out(hit: MonitorHit, title: str) -> MonitorHitOut:
    return MonitorHitOut(
        id=str(hit.id),
        title_id=hit.title_id,
        title=title,
        video_id=hit.video_id,
        url=hit.url,
        video_title=hit.video_title,
        channel_title=hit.channel_title,
        published_at=hit.published_at,
        duration_sec=hit.duration_sec,
        reason=hit.reason,
        status=hit.status,
        case_id=str(hit.case_id) if hit.case_id else None,
        found_at=hit.found_at,
    )


async def hits(db: AsyncSession, status_filter: str, cursor: str | None, limit: int) -> MonitorPage:
    query = (
        select(MonitorHit, Title.title)
        .join(Title, Title.id == MonitorHit.title_id)
        .where(MonitorHit.status == status_filter)
    )
    if cursor:
        at, hid = decode_cursor(cursor, 2)
        query = query.where(
            tuple_(MonitorHit.found_at, MonitorHit.id)
            < (datetime.fromisoformat(str(at)), uuid.UUID(str(hid)))
        )
    rows = (
        await db.execute(
            query.order_by(MonitorHit.found_at.desc(), MonitorHit.id.desc()).limit(limit + 1)
        )
    ).all()
    last = rows[limit - 1][0] if len(rows) > limit else None
    return MonitorPage(
        items=[hit_out(h, t) for h, t in rows[:limit]],
        next_cursor=encode_cursor([last.found_at.isoformat(), str(last.id)]) if last else None,
    )


async def _hit(db: AsyncSession, hit_id: str) -> tuple[MonitorHit, Title]:
    try:
        key = uuid.UUID(hit_id)
    except ValueError:
        key = None
    hit = await db.get(MonitorHit, key, with_for_update=True) if key else None
    title = await db.get(Title, hit.title_id) if hit else None
    if hit is None or title is None:
        raise AppError("MONITOR_HIT_NOT_FOUND", "No such suspect.", 404)
    return hit, title


async def review(db: AsyncSession, actor: uuid.UUID, hit_id: str, action: str) -> MonitorHitOut:
    """Dismiss a suspect, or open a takedown case for it (a case, not a filing)."""
    hit, title = await _hit(db, hit_id)
    if hit.status != "new":
        raise AppError("MONITOR_HIT_REVIEWED", "This suspect was already reviewed.", 409)
    if action == "open_case":
        case, _ = await takedowns.open_case(
            db,
            title_id=hit.title_id,
            url=hit.url,
            platform="youtube",
            source="monitor",
            actor=actor,
            note=f"Found by the daily YouTube search: {hit.video_title} ({hit.channel_title})",
        )
        hit.case_id, hit.status = case.id, "case_opened"
    else:
        hit.status = "dismissed"
    hit.reviewed_by, hit.reviewed_at = actor, datetime.now(UTC)
    await record(
        db,
        actor=actor,
        action=f"monitor.{hit.status}",
        target_type="monitor_hit",
        target_id=str(hit.id),
        details={"title_id": hit.title_id, "video_id": hit.video_id},
    )
    await db.commit()
    return hit_out(hit, title.title)
