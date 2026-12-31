"""Single-use email links: verification (24 h), password reset (1 h), keep-my-account (7 days)."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.security import new_token, token_digest
from app.modules.auth.models import EmailToken
from app.modules.users.models import User

TTL = {
    "verify": timedelta(hours=24),
    "reset": timedelta(hours=1),
    # Keeping an account set for deletion: valid for the whole grace period.
    "undelete": timedelta(days=7),
    # "This wasn't me" in a new-device email (D-144). Each sign-in's link stays valid on its
    # own, so a second sign-in can't cancel the first one's link.
    "notme": timedelta(days=7),
}
# Kinds whose earlier links keep working when a new one is issued.
KEEP_EARLIER = frozenset({"notme"})


async def issue(db: AsyncSession, user: User, kind: str) -> tuple[str, datetime]:
    """A new link for `user`; any earlier link of the same kind stops working (except the
    KEEP_EARLIER kinds, whose expired links are cleared instead)."""
    stale = delete(EmailToken).where(EmailToken.user_id == user.id, EmailToken.kind == kind)
    if kind in KEEP_EARLIER:
        stale = stale.where(EmailToken.expires_at <= datetime.now(UTC))
    await db.execute(stale)
    token = new_token()
    expires = datetime.now(UTC) + TTL[kind]
    db.add(
        EmailToken(user_id=user.id, kind=kind, token_hash=token_digest(token), expires_at=expires)
    )
    return token, expires


async def take(db: AsyncSession, kind: str, token: str) -> User:
    """Uses up a link: returns its user, or fails the same way for unknown, used or expired."""
    found = (
        await db.scalars(
            select(EmailToken).where(
                EmailToken.token_hash == token_digest(token), EmailToken.kind == kind
            )
        )
    ).first()
    invalid = AppError("TOKEN_INVALID", "This link has expired or was already used.", 400)
    if found is None:
        raise invalid
    await db.delete(found)
    if found.expires_at <= datetime.now(UTC):
        await db.commit()
        raise invalid
    user = await db.get(User, found.user_id)
    if user is None:
        raise invalid
    return user
