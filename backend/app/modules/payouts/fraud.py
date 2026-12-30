"""Suspicious watch time (D-115): flagged when a run is prepared, left out of the pool and the
premiere figures, and shown as excluded minutes on statements. An admin can flag a session by
hand or clear any flag; cleared flags stay cleared when the checks run again."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.payouts.models import PayoutBlock, WatchFlag
from app.modules.playback.models import PlaybackSession

# The month's qualified sessions, with their day in the payout time zone.
_MONTH = """
WITH s AS (
    SELECT id, user_id, title_id, network_hash, automated, credited_seconds, qualified_at,
           (qualified_at AT TIME ZONE :tz)::date AS day
    FROM playback_sessions
    WHERE qualified_at >= :start AND qualified_at < :end
)
"""

_RULES = {
    "blocked_account": """
        SELECT s.id, '' FROM s JOIN payout_blocklist b ON b.user_id = s.user_id
    """,
    "automation": """
        SELECT s.id, 'automated user agent' FROM s WHERE s.automated
    """,
    "account_hours": """
        SELECT s.id, 'over ' || :max_hours || ' h credited on ' || s.day
        FROM s JOIN (
            SELECT user_id, day FROM s WHERE user_id IS NOT NULL
            GROUP BY user_id, day HAVING sum(credited_seconds) > :max_seconds
        ) h ON h.user_id = s.user_id AND h.day = s.day
    """,
    "repeat_views": """
        SELECT x.id, 'view ' || x.n || ' of this title on ' || x.day FROM (
            SELECT id, day, row_number() OVER (
                PARTITION BY user_id, title_id, day ORDER BY qualified_at, id
            ) AS n
            FROM s WHERE user_id IS NOT NULL
        ) x WHERE x.n > :max_views
    """,
    "shared_network": """
        SELECT s.id, 'over ' || :max_accounts || ' accounts on one network on ' || s.day
        FROM s JOIN (
            SELECT network_hash, title_id, day FROM s WHERE network_hash IS NOT NULL
            GROUP BY network_hash, title_id, day
            HAVING count(DISTINCT coalesce(user_id::text, id)) > :max_accounts
        ) n ON n.network_hash = s.network_hash AND n.title_id = s.title_id AND n.day = s.day
    """,
}


async def check(
    db: AsyncSession, settings: Settings, start: datetime, end: datetime
) -> dict[str, int]:
    """Runs every rule over the month and stores new flags. Returns new flags per rule."""
    params = {
        "tz": settings.payout_timezone,
        "start": start,
        "end": end,
        "max_hours": f"{settings.fraud_max_hours_per_day:g}",
        "max_seconds": settings.fraud_max_hours_per_day * 3600,
        "max_views": settings.fraud_max_views_per_title_day,
        "max_accounts": settings.fraud_max_accounts_per_network,
    }
    added: dict[str, int] = {}
    for reason, rule in _RULES.items():
        result = await db.execute(
            text(
                _MONTH
                + "INSERT INTO watch_flags (session_id, reason, note) "
                + f"SELECT DISTINCT ON (r.id) r.id, '{reason}', left(r.note, 300) "
                + f"FROM ({rule}) AS r(id, note) ON CONFLICT DO NOTHING"
            ),
            params,
        )
        added[reason] = result.rowcount or 0  # type: ignore[attr-defined]
    return added


async def flag(db: AsyncSession, actor: uuid.UUID, session_id: str, note: str) -> WatchFlag:
    session = await db.get(PlaybackSession, session_id)
    if session is None:
        raise AppError("PLAYBACK_SESSION_NOT_FOUND", "No such playback session.", 404)
    row = await db.get(WatchFlag, (session_id, "manual"))
    if row is None:
        row = WatchFlag(session_id=session_id, reason="manual", note=note, flagged_by=actor)
        db.add(row)
    else:
        row.note, row.flagged_by, row.cleared_at, row.cleared_by = note, actor, None, None
    await record(
        db,
        actor=actor,
        action="payouts.watch_flagged",
        target_type="playback_session",
        target_id=session_id,
        details={"note": note},
    )
    await db.commit()
    return row


async def clear(
    db: AsyncSession, actor: uuid.UUID, session_id: str, reason: str, note: str
) -> WatchFlag:
    row = await db.get(WatchFlag, (session_id, reason))
    if row is None:
        raise AppError("WATCH_FLAG_NOT_FOUND", "No such flag.", 404)
    row.cleared_at, row.cleared_by, row.clear_note = datetime.now(UTC), actor, note
    await record(
        db,
        actor=actor,
        action="payouts.watch_flag_cleared",
        target_type="playback_session",
        target_id=session_id,
        details={"reason": reason, "note": note},
    )
    await db.commit()
    return row


async def block(db: AsyncSession, actor: uuid.UUID, user_id: uuid.UUID, reason: str) -> PayoutBlock:
    row = await db.get(PayoutBlock, user_id)
    if row is None:
        row = PayoutBlock(user_id=user_id, reason=reason, blocked_by=actor)
        db.add(row)
    else:
        row.reason, row.blocked_by = reason, actor
    await record(
        db,
        actor=actor,
        action="payouts.account_blocked",
        target_type="user",
        target_id=str(user_id),
        details={"reason": reason},
    )
    await db.commit()
    return row


async def unblock(db: AsyncSession, actor: uuid.UUID, user_id: uuid.UUID) -> None:
    row = await db.get(PayoutBlock, user_id)
    if row is None:
        raise AppError("PAYOUT_BLOCK_NOT_FOUND", "That account isn't blocked.", 404)
    await db.delete(row)
    await record(
        db,
        actor=actor,
        action="payouts.account_unblocked",
        target_type="user",
        target_id=str(user_id),
    )
    await db.commit()


async def flags_for(
    db: AsyncSession, start: datetime, end: datetime, limit: int = 500
) -> list[tuple[WatchFlag, PlaybackSession]]:
    rows = await db.execute(
        select(WatchFlag, PlaybackSession)
        .join(PlaybackSession, PlaybackSession.id == WatchFlag.session_id)
        .where(PlaybackSession.qualified_at >= start, PlaybackSession.qualified_at < end)
        .order_by(PlaybackSession.qualified_at.desc(), WatchFlag.reason)
        .limit(limit)
    )
    return [(f, s) for f, s in rows]
