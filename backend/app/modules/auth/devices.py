"""Known browsers and the new-device sign-in email (D-144).

Each browser gets a random id in an httpOnly cookie (`ag_device`); the account keeps only a
keyed hash of it. Signing in on a browser the account hasn't used before sends a security
email with "This wasn't me", which signs out everywhere. The first browser an account is seen
on (sign-up, or the first sign-in after this shipped) is recognised without an email: there is
nothing to compare it with yet.
"""

import hashlib
import hmac
import secrets
import uuid
from datetime import UTC, datetime

from fastapi import Request, Response
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.auth import emails, sessions, tokens
from app.modules.auth.models import KnownDevice
from app.modules.users.models import User

COOKIE = "ag_device"
MAX_AGE = 2 * 365 * 24 * 60 * 60
# A device id is 32 URL-safe characters; anything else in the cookie is ignored.
ID_LENGTH = 32


def _hash(settings: Settings, device_id: str) -> bytes:
    return hmac.new(
        settings.secret_key.encode(),
        f"known-device:{device_id}".encode(),
        hashlib.sha256,
    ).digest()


def _device_id(request: Request) -> str | None:
    value = request.cookies.get(COOKIE)
    if value and len(value) == ID_LENGTH and value.replace("-", "").replace("_", "").isalnum():
        return value
    return None


def _when(moment: datetime) -> str:
    return f"{moment:%H:%M} UTC on {moment.day} {moment:%B %Y}"


async def recognise(
    request: Request,
    response: Response,
    db: AsyncSession,
    settings: Settings,
    user: User,
    *,
    first_seen: bool = False,
) -> bool:
    """Records this browser for `user`, and queues the new-device email when the browser is new
    and the account already knows another one. `first_seen` (sign-up) never emails. Commits.
    Returns whether the email was queued."""
    now = datetime.now(UTC)
    device_id = _device_id(request) or secrets.token_urlsafe(24)
    digest = _hash(settings, device_id)
    label = sessions.device_label(request.headers.get("user-agent", ""))[:64]
    response.set_cookie(
        COOKIE,
        device_id,
        max_age=MAX_AGE,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        domain=settings.session_cookie_domain,
        path="/",
    )
    known = await db.scalar(
        select(KnownDevice.id).where(
            KnownDevice.user_id == user.id, KnownDevice.device_hash == digest
        )
    )
    if known is not None:
        await db.execute(
            update(KnownDevice).where(KnownDevice.id == known).values(last_seen_at=now, label=label)
        )
        await db.commit()
        return False
    others = await db.scalar(select(func.count()).where(KnownDevice.user_id == user.id))
    await db.execute(
        insert(KnownDevice)
        .values(
            user_id=user.id, device_hash=digest, label=label, first_seen_at=now, last_seen_at=now
        )
        .on_conflict_do_nothing(index_elements=["user_id", "device_hash"])
    )
    tell = bool(others) and not first_seen and user.email_verified_at is not None
    if not tell:
        await db.commit()
        return False
    token, expires = await tokens.issue(db, user, "notme")
    await db.commit()
    await emails.send(
        request,
        db,
        settings,
        user,
        "new_device",
        f"/account/not-me?token={token}",
        expires,
        extra={"device": label, "when": _when(now)},
    )
    return True


async def forget_all(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Every browser becomes new again (after "This wasn't me"). Does not commit."""
    await db.execute(delete(KnownDevice).where(KnownDevice.user_id == user_id))
