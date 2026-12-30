"""Sign-in sessions: an opaque token in an httpOnly cookie, stored only as its digest.

Lifetime (D-066): a session ends SESSION_ABSOLUTE_DAYS after sign-in, or SESSION_IDLE_DAYS after
it was last used, whichever comes first; use never extends the absolute end. The token is
rotated (a new session row, a new cookie and CSRF token) on sign-in, password change, two-step
checks and role changes, so a token seen before any of them stops working.

CSRF: every authenticated response carries `x-csrf-token`, an HMAC of the session id. The web
app keeps it in memory and sends it back on every change (POST/PUT/PATCH/DELETE); other sites
cannot read it (CORS), so they cannot forge one.
"""

import re
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import new_token, sign, signature_matches, token_digest
from app.modules.admin.models import UserRole
from app.modules.auth.models import Session
from app.modules.auth.schemas import Preferences, ProfileOut, SessionInfo, UserOut
from app.modules.profiles.models import Profile
from app.modules.users.models import OAuthAccount, User

CSRF_HEADER = "x-csrf-token"
# last_seen_at (for the idle limit and the devices list) is written at most this often.
SEEN_INTERVAL = timedelta(hours=1)


def device_label(user_agent: str) -> str:
    """'Chrome on Android' from a user agent: enough to recognise a device, no fingerprint."""
    ua = user_agent or ""
    rules = (
        (r"Edg/", "Edge"),
        (r"OPR/|Opera", "Opera"),
        (r"Firefox/", "Firefox"),
        (r"Chrome/", "Chrome"),
        (r"Safari/", "Safari"),
    )
    browser = next((name for pattern, name in rules if re.search(pattern, ua)), "Browser")
    systems = (
        (r"Android", "Android"),
        (r"iPhone|iPad|iPod", "iOS"),
        (r"Windows", "Windows"),
        (r"Mac OS X", "macOS"),
        (r"Linux", "Linux"),
    )
    system = next((name for pattern, name in systems if re.search(pattern, ua)), "this device")
    return f"{browser} on {system}"


def csrf_token(settings: Settings, session_id: uuid.UUID) -> str:
    return sign(settings.secret_key, f"csrf:{session_id}")


def csrf_valid(settings: Settings, session_id: uuid.UUID, token: str | None) -> bool:
    return bool(token) and signature_matches(settings.secret_key, f"csrf:{session_id}", token or "")


def set_cookie(response: Response, settings: Settings, token: str, expires_at: datetime) -> None:
    response.set_cookie(
        settings.session_cookie_name,
        token,
        max_age=max(round((expires_at - datetime.now(UTC)).total_seconds()), 0),
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.session_cookie_samesite,
        domain=settings.session_cookie_domain,
        path="/",
    )


def clear_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        settings.session_cookie_name,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.session_cookie_samesite,
        domain=settings.session_cookie_domain,
        path="/",
    )


def drop_csrf(response: Response) -> None:
    """A signed-out response carries no CSRF token."""
    if CSRF_HEADER in response.headers:
        del response.headers[CSRF_HEADER]


def _issue(response: Response, settings: Settings, session: Session, token: str) -> None:
    set_cookie(response, settings, token, session.expires_at)
    response.headers[CSRF_HEADER] = csrf_token(settings, session.id)


async def start(
    db: AsyncSession,
    response: Response,
    settings: Settings,
    user: User,
    user_agent: str,
    replace: Session | None = None,
) -> Session:
    """Signs `user` in on this device with a new token, replacing the device's previous session
    (whoever's it was) if any."""
    if replace is not None:
        await db.delete(replace)
    profiles = (
        await db.scalars(select(Profile.id).where(Profile.user_id == user.id).limit(2))
    ).all()
    token = new_token()
    now = datetime.now(UTC)
    session = Session(
        user_id=user.id,
        token_hash=token_digest(token),
        # With one profile there is nobody to ask "Who's watching?".
        profile_id=profiles[0] if len(profiles) == 1 else None,
        label=device_label(user_agent)[:64],
        last_seen_at=now,
        expires_at=now + timedelta(days=settings.session_absolute_days),
    )
    db.add(session)
    await db.flush()
    _issue(response, settings, session, token)
    return session


async def rotate(db: AsyncSession, response: Response, settings: Settings, old: Session) -> Session:
    """The same sign-in under a new token and id (so a new CSRF token too); the old token stops
    working. The absolute end stays where it was: rotation never lengthens a session."""
    token = new_token()
    session = Session(
        user_id=old.user_id,
        token_hash=token_digest(token),
        profile_id=old.profile_id,
        label=old.label,
        last_seen_at=datetime.now(UTC),
        expires_at=old.expires_at,
        mfa_verified_at=old.mfa_verified_at,
    )
    await db.delete(old)
    await db.flush()
    db.add(session)
    await db.flush()
    _issue(response, settings, session, token)
    return session


async def find(db: AsyncSession, settings: Settings, token: str) -> tuple[Session, User] | None:
    idle_since = datetime.now(UTC) - timedelta(days=settings.session_idle_days)
    row = (
        await db.execute(
            select(Session, User)
            .join(User, User.id == Session.user_id)
            .where(Session.token_hash == token_digest(token))
            .where(Session.expires_at > func.now())
            .where(Session.last_seen_at > idle_since)
            # An account set for deletion, or suspended (D-123), is signed out everywhere.
            .where(User.delete_after.is_(None))
            .where(User.suspended_at.is_(None))
        )
    ).first()
    return (row[0], row[1]) if row else None


def touch(session: Session) -> bool:
    """Records use (for the idle limit), at most once per SEEN_INTERVAL."""
    now = datetime.now(UTC)
    if now - session.last_seen_at < SEEN_INTERVAL:
        return False
    session.last_seen_at = now
    return True


async def revoke_all(db: AsyncSession, user_id: uuid.UUID, keep: uuid.UUID | None = None) -> None:
    query = delete(Session).where(Session.user_id == user_id)
    if keep is not None:
        query = query.where(Session.id != keep)
    await db.execute(query)


async def providers(db: AsyncSession, user: User) -> list[str]:
    linked = set(
        await db.scalars(select(OAuthAccount.provider).where(OAuthAccount.user_id == user.id))
    )
    out = ["password"] if user.password_hash else []
    if "google" in linked:
        out.append("google")
    return out


async def roles_of(db: AsyncSession, user_id: uuid.UUID) -> list[str]:
    return sorted(await db.scalars(select(UserRole.role).where(UserRole.user_id == user_id)))


def profile_out(profile: Profile) -> ProfileOut:
    return ProfileOut(
        id=str(profile.id),
        name=profile.name,
        avatar=profile.avatar,
        kids=profile.kids,
        max_age=profile.max_age,
        data_mode=profile.data_mode,
        preferences=Preferences.model_validate(profile.preferences),
        onboarded=profile.onboarded,
        circles=profile.circles,
    )


async def user_out(db: AsyncSession, user: User) -> UserOut:
    return UserOut(
        id=str(user.id),
        email=user.email,
        display_name=user.display_name,
        email_verified=user.email_verified,
        providers=await providers(db, user),
        created_at=user.created_at,
    )


async def info(db: AsyncSession, user: User | None, profile_id: uuid.UUID | None) -> SessionInfo:
    if user is None:
        return SessionInfo(user=None, profile=None, profiles_count=0)
    profiles = (await db.scalars(select(Profile).where(Profile.user_id == user.id))).all()
    current = next((p for p in profiles if p.id == profile_id), None)
    return SessionInfo(
        user=await user_out(db, user),
        profile=profile_out(current) if current else None,
        profiles_count=len(profiles),
    )
