"""Accounts and sign-in (spec 8.1, 13). Same contract as the web app's mock (D-028)."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select

from app.core import rate_limit
from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.core.errors import AppError, field_errors
from app.core.rate_limit import Limit
from app.core.security import hash_password, needs_rehash, verify_password
from app.modules.auth import emails, sessions, tokens
from app.modules.auth.deps import Account, CurrentViewer, DeviceViewer
from app.modules.auth.models import Session
from app.modules.auth.schemas import (
    ChangePasswordIn,
    DeviceSession,
    DeviceSessions,
    ForgotIn,
    LoginIn,
    ResetIn,
    SessionInfo,
    SignupIn,
    TokenIn,
)
from app.modules.profiles.models import Profile
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/auth", tags=["auth"])

AUTH_IP = Limit("auth_ip", 30, 60)
SIGNUP_IP = Limit("signup_ip", 10, 3600)
LOGIN_FAILURES = Limit("login_fail", 5, 15 * 60)
FORGOT_IP = Limit("forgot_ip", 10, 3600)
FORGOT_EMAIL = Limit("forgot_email", 3, 3600)
RESEND = Limit("verify_resend", 3, 3600)
LOCKED_MESSAGE = "Too many attempts. Wait 15 minutes or reset your password."


async def _ip_limit(request: Request, redis: RedisClient) -> None:
    await rate_limit.enforce(redis, AUTH_IP, client_ip(request))


IpLimited = Annotated[None, Depends(_ip_limit)]


def _ua(request: Request) -> str:
    return request.headers.get("user-agent", "")


@router.get("/session", response_model=SessionInfo)
async def get_session(v: CurrentViewer, db: DbSession) -> SessionInfo:
    return await sessions.info(db, v.user, v.session.profile_id if v.session else None)


@router.post("/signup", response_model=SessionInfo, status_code=201)
async def signup(
    body: SignupIn,
    request: Request,
    response: Response,
    v: DeviceViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    _: IpLimited,
) -> SessionInfo:
    await rate_limit.enforce(redis, SIGNUP_IP, client_ip(request))
    if (await db.scalars(select(User.id).where(User.email == body.email))).first():
        raise AppError(
            "EMAIL_TAKEN", "An account with this email already exists. Sign in instead.", 409
        )
    user = User(
        email=body.email,
        display_name=body.display_name,
        password_hash=hash_password(body.password),
    )
    db.add(user)
    await db.flush()
    db.add(Profile(user_id=user.id, name=body.display_name[:20]))
    await db.flush()
    session = await sessions.start(db, response, settings, user, _ua(request), replace=v.session)
    token, expires = await tokens.issue(db, user, "verify")
    await db.commit()
    await emails.send(
        request, db, settings, user, "verify_email", f"/verify?token={token}", expires
    )
    return await sessions.info(db, user, session.profile_id)


@router.post("/login", response_model=SessionInfo)
async def login(
    body: LoginIn,
    request: Request,
    response: Response,
    v: DeviceViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    _: IpLimited,
) -> SessionInfo:
    if await rate_limit.count(redis, LOGIN_FAILURES, body.email) >= LOGIN_FAILURES.limit:
        raise rate_limit.limited(LOGIN_FAILURES.window_seconds, LOCKED_MESSAGE)
    user = (await db.scalars(select(User).where(User.email == body.email))).first()
    # verify_password runs a full Argon2 check even with no account, so the answer takes the
    # same time either way, and the message is the same (no account enumeration).
    if not verify_password(body.password, user.password_hash if user else None) or user is None:
        await rate_limit.hit(redis, LOGIN_FAILURES, body.email)
        raise AppError("INVALID_CREDENTIALS", "That email and password do not match.", 401)
    await rate_limit.clear(redis, LOGIN_FAILURES, body.email)
    if user.password_hash and needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    session = await sessions.start(db, response, settings, user, _ua(request), replace=v.session)
    await db.commit()
    return await sessions.info(db, user, session.profile_id)


@router.post("/logout", status_code=204)
async def logout(
    v: CurrentViewer, response: Response, db: DbSession, settings: AppSettings
) -> None:
    if v.session is not None:
        await db.delete(v.session)
        await db.commit()
    sessions.clear_cookie(response, settings)
    sessions.drop_csrf(response)


@router.post("/verify", response_model=SessionInfo)
async def verify_email(body: TokenIn, v: DeviceViewer, db: DbSession) -> SessionInfo:
    user = await tokens.take(db, "verify", body.token)
    if user.email_verified_at is None:
        user.email_verified_at = datetime.now(UTC)
    await db.commit()
    return await sessions.info(db, v.user, v.session.profile_id if v.session else None)


@router.post("/verify/resend", status_code=204)
async def resend_verification(
    account: Account, request: Request, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    user = account.user
    if user.email_verified:
        return
    await rate_limit.enforce(
        redis,
        RESEND,
        str(user.id),
        "We've sent a few already. Check your inbox, or try again later.",
    )
    token, expires = await tokens.issue(db, user, "verify")
    await db.commit()
    await emails.send(
        request, db, settings, user, "verify_email", f"/verify?token={token}", expires
    )


@router.post("/password/forgot", status_code=204)
async def forgot_password(
    body: ForgotIn,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    _: IpLimited,
) -> None:
    """Always succeeds the same way, so nobody can learn which addresses have accounts."""
    await rate_limit.enforce(redis, FORGOT_IP, client_ip(request))
    allowed, _retry = await rate_limit.hit(redis, FORGOT_EMAIL, body.email)
    user = (await db.scalars(select(User).where(User.email == body.email))).first()
    if user is None or not allowed:
        return
    token, expires = await tokens.issue(db, user, "reset")
    await db.commit()
    await emails.send(
        request, db, settings, user, "password_reset", f"/reset?token={token}", expires
    )


@router.post("/password/reset", status_code=204)
async def reset_password(
    body: ResetIn, response: Response, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    user = await tokens.take(db, "reset", body.token)
    user.password_hash = hash_password(body.password)
    # Whoever had the old password is signed out everywhere; the lockout is lifted.
    await sessions.revoke_all(db, user.id)
    await db.commit()
    await rate_limit.clear(redis, LOGIN_FAILURES, user.email)
    sessions.clear_cookie(response, settings)


@router.post("/password/change", status_code=204)
async def change_password(body: ChangePasswordIn, account: Account, db: DbSession) -> None:
    user = account.user
    if not user.password_hash:
        raise AppError(
            "NO_PASSWORD",
            "This account signs in with Google. Use “Forgot password” to add a password.",
            409,
        )
    if not verify_password(body.current, user.password_hash):
        raise field_errors({"current": "Your current password is not right."}, status=400)
    user.password_hash = hash_password(body.password)
    # Other devices are signed out; this one stays.
    await sessions.revoke_all(db, user.id, keep=account.session.id)
    await db.commit()


@router.get("/sessions", response_model=DeviceSessions)
async def list_sessions(account: Account, db: DbSession) -> DeviceSessions:
    rows = (
        await db.scalars(
            select(Session)
            .where(Session.user_id == account.user.id, Session.expires_at > datetime.now(UTC))
            .order_by(Session.last_seen_at.desc())
        )
    ).all()
    return DeviceSessions(
        items=[
            DeviceSession(
                id=str(s.id),
                label=s.label,
                created_at=s.created_at,
                current=s.id == account.session.id,
            )
            for s in rows
        ]
    )


@router.post("/sessions/revoke-all", status_code=204)
async def revoke_all(
    account: Account, response: Response, db: DbSession, settings: AppSettings
) -> None:
    await sessions.revoke_all(db, account.user.id)
    await db.commit()
    sessions.clear_cookie(response, settings)
    sessions.drop_csrf(response)
