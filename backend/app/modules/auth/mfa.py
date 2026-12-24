"""TOTP two-factor for privileged roles (spec 13). Staff actions need a check within
MFA_MAX_AGE_HOURS on the session; codes are single-use and rate-limited.

Backup codes (D-066): ten one-time codes, shown once when two-step sign-in is turned on and
stored only as HMACs. Each one replaces an authenticator code once. A new set needs a code from
the authenticator app and replaces the old set.
"""

import hashlib
import hmac
import secrets
from datetime import UTC, datetime

from fastapi import APIRouter, Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit, totp
from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError, field_errors
from app.core.rate_limit import Limit
from app.core.security import decrypt, encrypt
from app.modules.admin.models import STAFF_ROLES, UserRole
from app.modules.audit.service import record
from app.modules.auth import sessions
from app.modules.auth.deps import Account
from app.modules.auth.models import BackupCode
from app.modules.auth.schemas import BackupCodes, CheckCodeIn, CodeIn, TotpSetup
from app.modules.users.models import User

router = APIRouter(prefix=f"{API_PREFIX}/auth/mfa", tags=["auth"])

CODE_ATTEMPTS = Limit("mfa_code", 5, 15 * 60)
WRONG_CODE = "That code is not right. Check your authenticator app and try again."
WRONG_BACKUP = "That backup code is not right, or it was already used."
TOO_MANY = "Too many codes. Wait 15 minutes."
# No 0/O, 1/I/L: easy to read off paper and type back.
BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
BACKUP_COUNT = 10


def _backup_digest(settings: Settings, code: str) -> bytes:
    normal = code.replace("-", "").upper()
    return hmac.new(
        settings.secret_key.encode(), f"mfa-backup:{normal}".encode(), hashlib.sha256
    ).digest()


async def _new_backup_codes(db: AsyncSession, settings: Settings, user: User) -> list[str]:
    """Replaces the user's backup codes with ten new ones and returns them (the only time they
    are visible)."""
    await db.execute(delete(BackupCode).where(BackupCode.user_id == user.id))
    codes = []
    for _ in range(BACKUP_COUNT):
        raw = "".join(secrets.choice(BACKUP_ALPHABET) for _ in range(8))
        codes.append(f"{raw[:4]}-{raw[4:]}")
    db.add_all(BackupCode(user_id=user.id, code_hash=_backup_digest(settings, c)) for c in codes)
    return codes


async def backup_codes_left(db: AsyncSession, user: User) -> int:
    return int(
        await db.scalar(
            select(func.count())
            .select_from(BackupCode)
            .where(BackupCode.user_id == user.id, BackupCode.used_at.is_(None))
        )
        or 0
    )


async def _check(
    user: User, secret_enc: str, code: str, settings: AppSettings, redis: RedisClient
) -> None:
    await rate_limit.enforce(redis, CODE_ATTEMPTS, str(user.id), TOO_MANY)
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


async def _use_backup_code(
    db: AsyncSession, user: User, code: str, settings: Settings, redis: RedisClient
) -> None:
    await rate_limit.enforce(redis, CODE_ATTEMPTS, str(user.id), TOO_MANY)
    found = (
        await db.scalars(
            select(BackupCode)
            .where(
                BackupCode.user_id == user.id,
                BackupCode.code_hash == _backup_digest(settings, code),
                BackupCode.used_at.is_(None),
            )
            .with_for_update()
        )
    ).first()
    if found is None:
        raise field_errors({"code": WRONG_BACKUP})
    found.used_at = datetime.now(UTC)
    await record(
        db, actor=user.id, action="mfa.backup_code_used", target_type="user", target_id=str(user.id)
    )
    await rate_limit.clear(redis, CODE_ATTEMPTS, str(user.id))


@router.post("/totp/enable", response_model=BackupCodes)
async def enable(
    body: CodeIn,
    account: Account,
    response: Response,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> BackupCodes:
    user = account.user
    if user.mfa_enabled:
        raise AppError("MFA_ALREADY_ENABLED", "Two-step sign-in is already on.", 409)
    if not user.mfa_pending_enc:
        raise AppError("MFA_SETUP_REQUIRED", "Start the setup first.", 409)
    await _check(user, user.mfa_pending_enc, body.code, settings, redis)
    user.mfa_secret_enc, user.mfa_pending_enc = user.mfa_pending_enc, None
    account.session.mfa_verified_at = datetime.now(UTC)
    codes = await _new_backup_codes(db, settings, user)
    await record(
        db, actor=user.id, action="mfa.enabled", target_type="user", target_id=str(user.id)
    )
    # A step up in what the session may do: it continues under a new token.
    await sessions.rotate(db, response, settings, account.session)
    await db.commit()
    return BackupCodes(backup_codes=codes)


@router.post("/verify", status_code=204)
async def verify(
    body: CheckCodeIn,
    account: Account,
    response: Response,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> None:
    """An authenticator code or a backup code."""
    user = account.user
    if not user.mfa_secret_enc:
        raise AppError("MFA_NOT_ENABLED", "Turn on two-step sign-in first.", 409)
    if body.code.isdigit():
        await _check(user, user.mfa_secret_enc, body.code, settings, redis)
    else:
        await _use_backup_code(db, user, body.code, settings, redis)
    account.session.mfa_verified_at = datetime.now(UTC)
    await sessions.rotate(db, response, settings, account.session)
    await db.commit()


@router.post("/backup-codes", response_model=BackupCodes)
async def regenerate_backup_codes(
    body: CodeIn, account: Account, db: DbSession, redis: RedisClient, settings: AppSettings
) -> BackupCodes:
    """Ten new backup codes (the old ones stop working). Needs a code from the authenticator app:
    a backup code cannot mint more backup codes."""
    user = account.user
    if not user.mfa_secret_enc:
        raise AppError("MFA_NOT_ENABLED", "Turn on two-step sign-in first.", 409)
    await _check(user, user.mfa_secret_enc, body.code, settings, redis)
    codes = await _new_backup_codes(db, settings, user)
    await record(
        db,
        actor=user.id,
        action="mfa.backup_codes_regenerated",
        target_type="user",
        target_id=str(user.id),
    )
    await db.commit()
    return BackupCodes(backup_codes=codes)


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
    await db.execute(delete(BackupCode).where(BackupCode.user_id == user.id))
    account.session.mfa_verified_at = None
    await record(
        db, actor=user.id, action="mfa.disabled", target_type="user", target_id=str(user.id)
    )
    await db.commit()
