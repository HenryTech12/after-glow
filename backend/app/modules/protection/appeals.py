"""Appeals against a leak-trace restriction (D-128).

Every restriction from a leak trace emails the holder the reason and a single-use link, valid
`APPEAL_WINDOW_DAYS`, to an appeal form. A suspended holder can't sign in, so the link itself is
the credential: only its SHA-256 is stored, it opens one appeal, and a newer restriction
replaces an unused link. A sent appeal waits in Studio → Protection for an admin, whose decision
(upheld, or overturned, which lifts what the restriction did) is audit-logged and emailed.
"""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.audit.service import record
from app.modules.email.service import Enqueue, queue_email
from app.modules.protection.models import PremiereBlock, RestrictionAppeal
from app.modules.protection.schemas import (
    AccountLiftIn,
    AppealDecisionIn,
    AppealOut,
    AppealPage,
    AppealView,
)
from app.modules.users.models import User

APPEAL_WINDOW_DAYS = 60


def _now() -> datetime:
    return datetime.now(UTC)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def link(settings: Settings, token: str) -> str:
    return f"{settings.public_web_url.rstrip('/')}/appeal?token={token}"


async def issue(
    db: AsyncSession,
    *,
    user: User,
    actor: uuid.UUID,
    reason: str,
    code: str | None,
) -> str:
    """A new appeal link for the restriction now in place; an unused earlier one stops working."""
    await db.execute(
        update(RestrictionAppeal)
        .where(RestrictionAppeal.user_id == user.id, RestrictionAppeal.status == "invited")
        .values(status="expired")
    )
    token = secrets.token_urlsafe(32)
    db.add(
        RestrictionAppeal(
            user_id=user.id,
            token_hash=_hash(token),
            expires_at=_now() + timedelta(days=APPEAL_WINDOW_DAYS),
            reason=reason,
            suspended=user.suspended_at is not None,
            premieres=await db.get(PremiereBlock, user.id) is not None,
            code=code,
            created_by=actor,
        )
    )
    return token


async def _by_token(db: AsyncSession, token: str) -> RestrictionAppeal:
    appeal = (
        await db.scalars(
            select(RestrictionAppeal).where(RestrictionAppeal.token_hash == _hash(token))
        )
    ).first()
    if appeal is None or appeal.status == "expired":
        raise AppError(
            "APPEAL_LINK_INVALID",
            "This appeal link isn't valid. Use the link in the latest email we sent you.",
            404,
        )
    if appeal.status == "invited" and appeal.expires_at <= _now():
        raise AppError(
            "APPEAL_LINK_EXPIRED",
            f"Appeals close {APPEAL_WINDOW_DAYS} days after the email. Reply to it to reach us.",
            410,
        )
    return appeal


def _view(a: RestrictionAppeal) -> AppealView:
    return AppealView(
        status=a.status,
        reason=a.reason,
        suspended=a.suspended,
        premieres=a.premieres,
        restricted_at=a.created_at,
        expires_at=a.expires_at,
        submitted_at=a.submitted_at,
        decided_at=a.decided_at,
    )


async def view(db: AsyncSession, token: str) -> AppealView:
    return _view(await _by_token(db, token))


async def submit(db: AsyncSession, token: str, message: str) -> AppealView:
    appeal = await _by_token(db, token)
    if appeal.status != "invited":
        raise AppError("APPEAL_ALREADY_SENT", "You've sent this appeal. We'll email you.", 409)
    appeal.status = "open"
    appeal.message = message.strip()
    appeal.submitted_at = _now()
    await record(
        db,
        actor=appeal.user_id,
        action="protection.appeal_sent",
        target_type="appeal",
        target_id=str(appeal.id),
        details={},
    )
    await db.commit()
    await db.refresh(appeal)
    return _view(appeal)


async def _out(db: AsyncSession, a: RestrictionAppeal, user: User) -> AppealOut:
    return AppealOut(
        id=str(a.id),
        user_id=str(user.id),
        email=user.email,
        display_name=user.display_name,
        status=a.status,
        reason=a.reason,
        suspended=a.suspended,
        premieres=a.premieres,
        code=a.code,
        message=a.message,
        restricted_at=a.created_at,
        submitted_at=a.submitted_at,
        decided_at=a.decided_at,
        decision_note=a.decision_note,
        still_suspended=user.suspended_at is not None,
        still_blocked=await db.get(PremiereBlock, user.id) is not None,
    )


async def queue(db: AsyncSession, status: str, cursor: str | None, limit: int) -> AppealPage:
    """Sent appeals oldest first, so the longest wait is decided first; decided ones newest
    first. Links nobody has used yet aren't appeals and aren't listed."""
    q = select(RestrictionAppeal, User).join(User, User.id == RestrictionAppeal.user_id)
    if status == "open":
        q = q.where(RestrictionAppeal.status == "open").order_by(
            RestrictionAppeal.submitted_at, RestrictionAppeal.id
        )
    else:
        q = q.where(RestrictionAppeal.status.in_(("upheld", "overturned"))).order_by(
            RestrictionAppeal.decided_at.desc(), RestrictionAppeal.id
        )
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    rows = (await db.execute(q.offset(offset).limit(limit + 1))).all()
    items = [await _out(db, a, u) for a, u in rows[:limit]]
    waiting = await db.scalar(
        select(func.count())
        .select_from(RestrictionAppeal)
        .where(RestrictionAppeal.status == "open")
    )
    return AppealPage(
        items=items,
        next_cursor=str(offset + limit) if len(rows) > limit else None,
        open=int(waiting or 0),
    )


async def decide(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    actor: uuid.UUID,
    appeal_id: str,
    body: AppealDecisionIn,
) -> AppealOut:
    from app.modules.protection import trace

    try:
        key = uuid.UUID(appeal_id)
    except ValueError:
        key = None
    appeal = await db.get(RestrictionAppeal, key) if key else None
    if appeal is None or appeal.status in ("invited", "expired"):
        raise AppError("APPEAL_NOT_FOUND", "No such appeal.", 404)
    if appeal.status != "open":
        raise AppError("APPEAL_DECIDED", "This appeal has already been decided.", 409)
    user = await db.get(User, appeal.user_id)
    assert user is not None
    if body.outcome == "overturned":
        await trace.lift(
            db,
            actor,
            str(user.id),
            AccountLiftIn(
                premieres=appeal.premieres,
                suspension=appeal.suspended,
                note=f"Appeal overturned: {body.note}"[:300],
            ),
        )
    appeal.status = body.outcome
    appeal.decided_by = actor
    appeal.decided_at = _now()
    appeal.decision_note = body.note.strip()
    await record(
        db,
        actor=actor,
        action=f"protection.appeal_{body.outcome}",
        target_type="appeal",
        target_id=str(appeal.id),
        details={"user_id": str(user.id), "note": body.note},
    )
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template="appeal_outcome",
        priority="security",
        context={
            "name": user.display_name,
            "outcome": body.outcome,
            "note": appeal.decision_note,
            "link": settings.public_web_url,
        },
        enqueue=enqueue,
    )
    await db.refresh(appeal)
    await db.refresh(user)
    return await _out(db, appeal, user)
