"""TOTP two-factor for privileged roles (spec 13). Staff actions need a check within
MFA_MAX_AGE_HOURS on the session; codes are single-use and rate-limited."""

from datetime import UTC, datetime

from fastapi import APIRouter
from sqlalchemy import select

from app.core import rate_limit, totp
from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError, field_errors
from app.core.rate_limit import Limit
from app.core.security import decrypt, encrypt
from app.modules.admin.models import STAFF_ROLES, UserRole
from app.modules.audit.service import record
from app.modules.auth.deps import Account
from app.modules.auth.schemas import CodeIn, TotpSetup
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/auth/mfa", tags=["auth"])

CODE_ATTEMPTS = Limit("mfa_code", 5, 15 * 60)
WRONG_CODE = "That code is not right. Check your authenticator app and try again."


async def _check(
    user: User, secret_enc: str, code: str, settings: AppSettings, redis: RedisClient
) -> None:
    await rate_limit.enforce(redis, CODE_ATTEMPTS, str(user.id), "Too many codes. Wait 15 minutes.")
    counter = totp.counter_for(decrypt(settings.data_encryption_key, secret_enc), code)
    # A code is good once: replaying an accepted code (or an older one) fails.
    if counter is None or (user.mfa_last_counter is not None and counter <= user.mfa_last_counter):
        raise field_errors({"code": WRONG_CODE})
    user.mfa_last_counter = counter
    await rate_limit.clear(redis, CODE_ATTEMPTS, str(user.id))


@router.post("/totp/setup", response_model=TotpSetup)
async def setup(account: Account, db: DbSession, settings: AppSettings) -> TotpSetup:
    user = account.user
    if user.mfa_enabled:
        raise AppError("MFA_ALREADY_ENABLED", "Two-step sign-in is already on.", 409)
    secret = totp.new_secret()
    user.mfa_pending_enc = encrypt(settings.data_encryption_key, secret)
    await db.commit()
    return TotpSetup(
        secret=secret, otpauth_uri=totp.provisioning_uri(secret, user.email, settings.brand_name)
    )


@router.post("/totp/enable", status_code=204)
async def enable(
    body: CodeIn, account: Account, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    user = account.user
    if user.mfa_enabled:
        raise AppError("MFA_ALREADY_ENABLED", "Two-step sign-in is already on.", 409)
    if not user.mfa_pending_enc:
        raise AppError("MFA_SETUP_REQUIRED", "Start the setup first.", 409)
    await _check(user, user.mfa_pending_enc, body.code, settings, redis)
    user.mfa_secret_enc, user.mfa_pending_enc = user.mfa_pending_enc, None
    account.session.mfa_verified_at = datetime.now(UTC)
    await record(
        db, actor=user.id, action="mfa.enabled", target_type="user", target_id=str(user.id)
    )
    await db.commit()


@router.post("/verify", status_code=204)
async def verify(
    body: CodeIn, account: Account, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    user = account.user
    if not user.mfa_secret_enc:
        raise AppError("MFA_NOT_ENABLED", "Turn on two-step sign-in first.", 409)
    await _check(user, user.mfa_secret_enc, body.code, settings, redis)
    account.session.mfa_verified_at = datetime.now(UTC)
    await db.commit()


@router.delete("/totp", status_code=204)
async def disable(
    body: CodeIn, account: Account, db: DbSession, redis: RedisClient, settings: AppSettings
) -> None:
    user = account.user
    if not user.mfa_secret_enc:
        raise AppError("MFA_NOT_ENABLED", "Two-step sign-in is already off.", 409)
    held = set(await db.scalars(select(UserRole.role).where(UserRole.user_id == user.id)))
    if held & STAFF_ROLES:
        raise AppError(
            "MFA_REQUIRED_FOR_STAFF", "Staff accounts must keep two-step sign-in on.", 409
        )
    await _check(user, user.mfa_secret_enc, body.code, settings, redis)
    user.mfa_secret_enc = None
    user.mfa_last_counter = None
    account.session.mfa_verified_at = None
    await record(
        db, actor=user.id, action="mfa.disabled", target_type="user", target_id=str(user.id)
    )
    await db.commit()
