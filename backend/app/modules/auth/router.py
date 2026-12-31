"""Accounts and sign-in (spec 8.1, 13). Same contract as the web app's mock (D-028)."""

from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.core import rate_limit
from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, HttpClient, RedisClient, client_ip
from app.core.errors import AppError, field_errors
from app.core.rate_limit import Backoff, Limit
from app.core.security import (
    hash_password,
    needs_rehash,
    new_token,
    token_digest,
    verify_password,
)
from app.integrations.captcha import captcha_from_settings
from app.modules.audit.service import record
from app.modules.auth import devices, emails, sessions, tokens
from app.modules.auth.deps import Account, CurrentViewer, DeviceViewer
from app.modules.auth.google import safe_next
from app.modules.auth.models import EmailToken, Session, SignupRequest
from app.modules.auth.schemas import (
    ChangePasswordIn,
    DeviceSession,
    DeviceSessions,
    ForgotIn,
    LoginIn,
    ResetIn,
    SessionInfo,
    SignupAccepted,
    SignupIn,
    TokenIn,
)
from app.modules.profiles.models import Profile
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/auth", tags=["auth"])

AUTH_IP = Limit("auth_ip", 30, 60)
SIGNUP_IP = Limit("signup_ip", 10, 3600)
SIGNUP_EMAIL = Limit("signup_email", 3, 3600)
SIGNUP_TTL = timedelta(hours=24)
# Failed sign-ins slow down, never lock (D-066). Per email: free for 3 failures in an hour, then
# 1, 2, 4… seconds up to 30. Per IP (many people can share one, e.g. carrier NAT): free for 10,
# then up to 60 seconds. From 3 failures for an address, or 10 from one IP (many people share
# a carrier-grade NAT, D-066), the next try needs a Turnstile answer.
LOGIN_EMAIL = Backoff("login_email", free=3, cap_seconds=30)
LOGIN_IP = Backoff("login_ip", free=10, cap_seconds=60)
CHALLENGE_AFTER = 3
CHALLENGE_AFTER_IP = 10
FORGOT_IP = Limit("forgot_ip", 10, 3600)
FORGOT_EMAIL = Limit("forgot_email", 3, 3600)
RESEND = Limit("verify_resend", 3, 3600)
LINK_EXPIRED = "This link has expired or was already used."


async def _ip_limit(request: Request, redis: RedisClient) -> None:
    await rate_limit.enforce(redis, AUTH_IP, client_ip(request))


IpLimited = Annotated[None, Depends(_ip_limit)]


def _ua(request: Request) -> str:
    return request.headers.get("user-agent", "")


@router.get("/session", response_model=SessionInfo)
async def get_session(v: CurrentViewer, db: DbSession) -> SessionInfo:
    return await sessions.info(db, v.user, v.session.profile_id if v.session else None)


@router.post("/signup", response_model=SignupAccepted, status_code=202)
async def signup(
    body: SignupIn,
    request: Request,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    _: IpLimited,
) -> SignupAccepted:
    """Always answers "check your email", whether or not the address has an account: a new
    address gets a link that creates the account, an existing one gets a note to sign in."""
    await rate_limit.enforce(redis, SIGNUP_IP, client_ip(request))
    # Hash in both cases, so the answer takes the same time.
    password_hash = hash_password(body.password)
    accepted = SignupAccepted(email=body.email)
    allowed, _retry = await rate_limit.hit(redis, SIGNUP_EMAIL, body.email)
    if not allowed:
        return accepted
    user = (await db.scalars(select(User).where(User.email == body.email))).first()
    if user is not None:
        await emails.send(request, db, settings, user, "signup_existing", "/login", None)
        return accepted
    token = new_token()
    expires = datetime.now(UTC) + SIGNUP_TTL
    db.add(
        SignupRequest(
            email=body.email,
            display_name=body.display_name,
            password_hash=password_hash,
            token_hash=token_digest(token),
            expires_at=expires,
        )
    )
    await db.flush()
    path = f"/verify?token={token}&next={quote(safe_next(body.next), safe='/')}"
    await emails.send_to(
        request,
        db,
        settings,
        user_id=None,
        to=body.email,
        name=body.display_name,
        template="verify_email",
        path=path,
        expires_at=expires,
    )
    return accepted


async def _finish_signup(
    pending: SignupRequest,
    request: Request,
    response: Response,
    v: DeviceViewer,
    db: DbSession,
    settings: AppSettings,
) -> SessionInfo:
    """Opening the sign-up link creates the account (its address is now proven) and signs in."""
    email = pending.email
    expired = pending.expires_at <= datetime.now(UTC)
    # Every pending sign-up for the address ends here: only one account per address.
    await db.execute(delete(SignupRequest).where(SignupRequest.email == email))
    if expired:
        await db.commit()
        raise AppError("TOKEN_INVALID", LINK_EXPIRED, 400)
    if (await db.scalars(select(User.id).where(User.email == email))).first():
        await db.commit()
        raise AppError("ACCOUNT_EXISTS", "This email already has an account. Sign in instead.", 409)
    user = User(
        email=email,
        display_name=pending.display_name,
        password_hash=pending.password_hash,
        email_verified_at=datetime.now(UTC),
    )
    db.add(user)
    try:
        await db.flush()
    except IntegrityError as exc:  # the same link opened twice at once
        await db.rollback()
        raise AppError("TOKEN_INVALID", LINK_EXPIRED, 400) from exc
    db.add(Profile(user_id=user.id, name=pending.display_name[:20]))
    await db.flush()
    session = await sessions.start(db, response, settings, user, _ua(request), replace=v.session)
    await db.commit()
    await devices.recognise(request, response, db, settings, user, first_seen=True)
    return await sessions.info(db, user, session.profile_id)


@router.post("/login", response_model=SessionInfo)
async def login(
    body: LoginIn,
    request: Request,
    response: Response,
    v: DeviceViewer,
    db: DbSession,
    redis: RedisClient,
    http: HttpClient,
    settings: AppSettings,
    _: IpLimited,
) -> SessionInfo:
    ip = client_ip(request)
    wait = max(
        await rate_limit.backoff_wait(redis, LOGIN_EMAIL, body.email),
        await rate_limit.backoff_wait(redis, LOGIN_IP, ip),
    )
    if wait:
        unit = "second" if wait == 1 else "seconds"
        raise rate_limit.limited(wait, f"Too many tries. Wait {wait} {unit}, then try again.")
    challenge_needed = (
        await rate_limit.backoff_failures(redis, LOGIN_EMAIL, body.email) >= CHALLENGE_AFTER
        or await rate_limit.backoff_failures(redis, LOGIN_IP, ip) >= CHALLENGE_AFTER_IP
    )
    if challenge_needed:
        if not body.challenge:
            raise AppError(
                "CHALLENGE_REQUIRED", "Confirm you’re not a robot, then sign in again.", 403
            )
        if not await captcha_from_settings(settings, http).verify(body.challenge, ip):
            raise AppError("CHALLENGE_FAILED", "That check didn’t work. Try it again.", 403)
    user = (await db.scalars(select(User).where(User.email == body.email))).first()
    # verify_password runs a full Argon2 check even with no account, so the answer takes the
    # same time either way, and the message is the same (no account enumeration).
    if not verify_password(body.password, user.password_hash if user else None) or user is None:
        by_email = await rate_limit.backoff_fail(redis, LOGIN_EMAIL, body.email)
        by_ip = await rate_limit.backoff_fail(redis, LOGIN_IP, ip)
        raise AppError(
            "INVALID_CREDENTIALS",
            "That email and password do not match.",
            401,
            details={
                "challenge_required": by_email >= CHALLENGE_AFTER or by_ip >= CHALLENGE_AFTER_IP
            },
        )
    if user.suspended_at is not None:
        raise AppError(
            "ACCOUNT_SUSPENDED",
            "This account is suspended. Contact support if you think this is a mistake.",
            403,
        )
    if user.delete_after is not None:
        raise AppError(
            "ACCOUNT_DELETION_PENDING",
            f"This account is set to be deleted on {_day(user.delete_after)}. "
            "Use the link we emailed you to keep it.",
            409,
        )
    # Only the per-email count resets: a success must not wipe an address's attackers' tally
    # for their IP.
    await rate_limit.backoff_clear(redis, LOGIN_EMAIL, body.email)
    if user.password_hash and needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    session = await sessions.start(db, response, settings, user, _ua(request), replace=v.session)
    await db.commit()
    await devices.recognise(request, response, db, settings, user)
    return await sessions.info(db, user, session.profile_id)


def _day(moment: datetime) -> str:
    return f"{moment.day} {moment:%B %Y}"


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
async def verify_email(
    body: TokenIn,
    request: Request,
    response: Response,
    v: DeviceViewer,
    db: DbSession,
    settings: AppSettings,
) -> SessionInfo:
    """A sign-up link (creates the account and signs in) or an address check for an account."""
    pending = (
        await db.scalars(
            select(SignupRequest).where(SignupRequest.token_hash == token_digest(body.token))
        )
    ).first()
    if pending is not None:
        return await _finish_signup(pending, request, response, v, db, settings)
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
    await rate_limit.backoff_clear(redis, LOGIN_EMAIL, user.email)
    sessions.clear_cookie(response, settings)


@router.post("/password/change", status_code=204)
async def change_password(
    body: ChangePasswordIn,
    account: Account,
    response: Response,
    db: DbSession,
    settings: AppSettings,
) -> None:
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
    # Other devices are signed out; this one stays, under a new token.
    await sessions.revoke_all(db, user.id, keep=account.session.id)
    await sessions.rotate(db, response, settings, account.session)
    await db.commit()


@router.post("/restore", status_code=204)
async def restore_account(body: TokenIn, db: DbSession) -> None:
    """The link in the deletion email: keeps an account that was set to be deleted."""
    user = await tokens.take(db, "undelete", body.token)
    if user.delete_after is not None:
        user.delete_after = None
        await record(
            db,
            actor=user.id,
            action="account.deletion_cancelled",
            target_type="user",
            target_id=str(user.id),
        )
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


class NotMeOut(BaseModel):
    signed_out: bool
    reset_sent: bool


@router.post("/not-me", response_model=NotMeOut)
async def not_me(
    body: TokenIn,
    request: Request,
    response: Response,
    db: DbSession,
    settings: AppSettings,
    _: IpLimited,
) -> NotMeOut:
    """ "This wasn't me" from a new-device email (D-144): no sign-in needed (the link is the
    authority, and whoever signed in may have changed the password). Ends every session,
    forgets every browser, and sends a password-reset link if the account has a password."""
    user = await tokens.take(db, "notme", body.token)
    await sessions.revoke_all(db, user.id)
    await devices.forget_all(db, user.id)
    await db.execute(
        delete(EmailToken).where(EmailToken.user_id == user.id, EmailToken.kind == "notme")
    )
    await record(
        db,
        actor=user.id,
        action="account.not_me",
        target_type="user",
        target_id=str(user.id),
    )
    reset = None
    if user.password_hash:
        reset = await tokens.issue(db, user, "reset")
    await db.commit()
    if reset is not None:
        token, expires = reset
        await emails.send(
            request, db, settings, user, "password_reset", f"/reset?token={token}", expires
        )
    sessions.clear_cookie(response, settings)
    sessions.drop_csrf(response)
    return NotMeOut(signed_out=True, reset_sent=reset is not None)
