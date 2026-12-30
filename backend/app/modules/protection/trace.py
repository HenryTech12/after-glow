"""Leak tracing (D-123): from a code seen in a pirated copy to the session, account and time,
and the account actions that follow (block from premieres, suspend). Admins only; every trace
and action is audit-logged."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.admin.models import STAFF_ROLES
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.catalogue.models import Title
from app.modules.email.service import Enqueue, queue_email
from app.modules.playback.models import PlaybackSession
from app.modules.protection import appeals, watermark
from app.modules.protection.models import PremiereBlock, WatermarkCode
from app.modules.protection.schemas import (
    AccountActionIn,
    AccountLiftIn,
    TraceAccount,
    TraceOut,
    TraceSession,
)
from app.modules.users.models import User


def _now() -> datetime:
    return datetime.now(UTC)


async def account_out(db: AsyncSession, user: User) -> TraceAccount:
    codes = await db.scalar(
        select(func.count()).select_from(WatermarkCode).where(WatermarkCode.user_id == user.id)
    )
    return TraceAccount(
        id=str(user.id),
        email=user.email,
        display_name=user.display_name,
        created_at=user.created_at,
        suspended_at=user.suspended_at,
        suspended_reason=user.suspended_reason,
        premiere_blocked=await db.get(PremiereBlock, user.id) is not None,
        watermarked_sessions=int(codes or 0),
    )


async def trace(db: AsyncSession, actor: uuid.UUID, raw: str) -> TraceOut:
    code = watermark.normalise(raw)
    if code is None:
        raise AppError(
            "WATERMARK_CODE_INVALID",
            "That isn't a watermark code: they are 8 letters and numbers, like ABCD-2345.",
            422,
        )
    row = await db.get(WatermarkCode, code)
    # Every look-up is logged, found or not: a trace reveals who watched what.
    await record(
        db,
        actor=actor,
        action="protection.trace",
        target_type="watermark_code",
        target_id=code,
        details={"found": row is not None},
    )
    await db.commit()
    if row is None:
        raise AppError(
            "WATERMARK_CODE_NOT_FOUND",
            "No session had that code. Check it against the recording, or it may be older "
            "than the retention period.",
            404,
        )
    title = await db.get(Title, row.title_id)
    session = await db.get(PlaybackSession, row.session_id)
    user = await db.get(User, row.user_id) if row.user_id else None
    return TraceOut(
        code=watermark.display(row.code),
        issued_at=row.issued_at,
        reason=row.reason,
        title_id=row.title_id,
        title=title.title if title else row.title_id,
        episode_id=row.episode_id,
        session=TraceSession(
            id=row.session_id,
            device=row.device,
            territory=row.territory,
            network_hash=row.network_hash,
            party_id=row.party_id,
            started_at=session.started_at if session else None,
            last_seen_at=session.last_seen_at if session else None,
            ended_at=session.ended_at if session else None,
            played_seconds=session.played_seconds if session else None,
        ),
        account=await account_out(db, user) if user else None,
    )


async def _target(db: AsyncSession, actor: uuid.UUID, user_id: str) -> User:
    try:
        key = uuid.UUID(user_id)
    except ValueError:
        key = None
    user = await db.get(User, key) if key else None
    if user is None:
        raise AppError("USER_NOT_FOUND", "No such account.", 404)
    if user.id == actor:
        raise AppError("CANNOT_RESTRICT_SELF", "You can't restrict your own account.", 409)
    if set(await sessions.roles_of(db, user.id)) & STAFF_ROLES:
        raise AppError(
            "CANNOT_RESTRICT_STAFF",
            "This account has a Studio staff role. Remove the role first, then try again.",
            409,
        )
    return user


async def restrict(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    actor: uuid.UUID,
    user_id: str,
    body: AccountActionIn,
) -> TraceAccount:
    """One click from a trace: bar from premieres and/or suspend, then tell the account."""
    user = await _target(db, actor, user_id)
    done: list[str] = []
    if body.block_premieres and await db.get(PremiereBlock, user.id) is None:
        db.add(PremiereBlock(user_id=user.id, reason=body.reason, created_by=actor))
        await record(
            db,
            actor=actor,
            action="protection.premiere_block",
            target_type="user",
            target_id=str(user.id),
            details={"reason": body.reason, "code": body.code},
        )
        done.append("premieres")
    if body.suspend and user.suspended_at is None:
        user.suspended_at = _now()
        user.suspended_reason = body.reason
        # Signed out everywhere now; sessions.find refuses the account from here on.
        await sessions.revoke_all(db, user.id)
        await record(
            db,
            actor=actor,
            action="protection.suspend",
            target_type="user",
            target_id=str(user.id),
            details={"reason": body.reason, "code": body.code},
        )
        done.append("suspended")
    if not done:
        await db.commit()
        return await account_out(db, user)
    what = (
        "we have suspended your account, so you can't sign in."
        if "suspended" in done
        else "your account can no longer watch premieres."
    )
    if done == ["premieres", "suspended"]:
        what = "we have suspended your account and barred it from premieres."
    token = await appeals.issue(db, user=user, actor=actor, reason=body.reason, code=body.code)
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template="account_restricted",
        priority="security",
        context={
            "name": user.display_name,
            "what": what,
            "reason": body.reason,
            "days": str(appeals.APPEAL_WINDOW_DAYS),
            "link": appeals.link(settings, token),
        },
        enqueue=enqueue,
    )
    return await account_out(db, user)


async def lift(
    db: AsyncSession, actor: uuid.UUID, user_id: str, body: AccountLiftIn
) -> TraceAccount:
    user = await _target(db, actor, user_id)
    if body.premieres:
        block = await db.get(PremiereBlock, user.id)
        if block is not None:
            await db.delete(block)
            await record(
                db,
                actor=actor,
                action="protection.premiere_unblock",
                target_type="user",
                target_id=str(user.id),
                details={"note": body.note},
            )
    if body.suspension and user.suspended_at is not None:
        user.suspended_at = None
        user.suspended_reason = None
        await record(
            db,
            actor=actor,
            action="protection.reinstate",
            target_type="user",
            target_id=str(user.id),
            details={"note": body.note},
        )
    await db.commit()
    return await account_out(db, user)
