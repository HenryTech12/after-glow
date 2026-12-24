"""Who is asking: the signed-in user and profile, or a guest. Rules are enforced here, on the
server (spec rule 8); the web app's checks are only a convenience."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, Request, Response
from sqlalchemy import select

from app.core.config import Settings
from app.core.deps import AppSettings, DbSession
from app.core.errors import AppError
from app.modules.admin.models import STAFF_ROLES
from app.modules.auth import sessions
from app.modules.auth.models import Session
from app.modules.profiles.models import Profile
from app.modules.users.models import User

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


@dataclass
class Viewer:
    session: Session | None
    user: User | None

    @property
    def signed_in(self) -> bool:
        return self.user is not None


async def _load(
    request: Request, response: Response, db: DbSession, settings: Settings, csrf: bool
) -> Viewer:
    token = request.cookies.get(settings.session_cookie_name)
    found = await sessions.find(db, token) if token else None
    if found is None:
        return Viewer(session=None, user=None)
    session, user = found
    if (
        csrf
        and request.method not in SAFE_METHODS
        and not sessions.csrf_valid(settings, session.id, request.headers.get(sessions.CSRF_HEADER))
    ):
        raise AppError(
            "CSRF_FAILED", "This request is missing its security token. Reload and try again.", 403
        )
    if sessions.refresh(session, settings):
        await db.commit()
        sessions.set_cookie(response, settings, token or "")
    response.headers[sessions.CSRF_HEADER] = sessions.csrf_token(settings, session.id)
    return Viewer(session=session, user=user)


async def viewer(
    request: Request, response: Response, db: DbSession, settings: AppSettings
) -> Viewer:
    """The caller, with CSRF checked on every change made under a session."""
    return await _load(request, response, db, settings, csrf=True)


async def device_viewer(
    request: Request, response: Response, db: DbSession, settings: AppSettings
) -> Viewer:
    """The caller, without the CSRF check: for sign-in, sign-up and token links, which do not act
    with the authority of an existing session (they only replace it)."""
    return await _load(request, response, db, settings, csrf=False)


CurrentViewer = Annotated[Viewer, Depends(viewer)]
DeviceViewer = Annotated[Viewer, Depends(device_viewer)]


@dataclass
class SignedIn:
    session: Session
    user: User


@dataclass
class Watching:
    session: Session
    user: User
    profile: Profile


def require_user(v: CurrentViewer) -> SignedIn:
    if v.session is None or v.user is None:
        raise AppError("UNAUTHENTICATED", "Sign in to continue.", 401)
    return SignedIn(session=v.session, user=v.user)


Account = Annotated[SignedIn, Depends(require_user)]


async def require_profile(account: Account, db: DbSession) -> Watching:
    profile_id = account.session.profile_id
    profile = await db.get(Profile, profile_id) if profile_id else None
    if profile is None or profile.user_id != account.user.id:
        raise AppError("PROFILE_REQUIRED", "Choose who is watching first.", 409)
    return Watching(session=account.session, user=account.user, profile=profile)


CurrentProfile = Annotated[Watching, Depends(require_profile)]


def mfa_fresh(session: Session, settings: Settings) -> bool:
    verified = session.mfa_verified_at
    return verified is not None and datetime.now(UTC) - verified <= timedelta(
        hours=settings.mfa_max_age_hours
    )


def require_roles(*allowed: str) -> object:
    """A dependency: the caller holds one of `allowed` (admin holds them all). Staff roles also
    need a TOTP check within MFA_MAX_AGE_HOURS on this session (spec 13)."""

    async def check(account: Account, db: DbSession, settings: AppSettings) -> SignedIn:
        held = set(await sessions.roles_of(db, account.user.id))
        if not (held & set(allowed)) and "admin" not in held:
            raise AppError("STUDIO_FORBIDDEN", "Your role can’t do that.", 403)
        granting = held & (set(allowed) | {"admin"})
        if granting & STAFF_ROLES and not mfa_fresh(account.session, settings):
            raise AppError(
                "MFA_REQUIRED", "Confirm it's you with your authenticator code first.", 403
            )
        return account

    return Depends(check)


async def user_by_id(db: DbSession, user_id: str) -> User | None:
    try:
        key = uuid.UUID(user_id)
    except ValueError:
        return None
    return (await db.scalars(select(User).where(User.id == key))).first()
