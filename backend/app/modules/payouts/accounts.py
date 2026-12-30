"""Producer bank accounts (D-116).

Adding an account is two calls: `resolve` asks Paystack for the account's name and returns it
with a short-lived token; `confirm` takes that token (the producer has seen the name), creates
a Paystack transfer recipient and saves the account. A first account added with the account's
password is active at once; any change, and a first account without a password, waits out
PAYOUT_ACCOUNT_HOLD_HOURS, during which payouts wait. Every change is emailed and audit-logged.
"""

import json
import logging
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError, field_errors
from app.core.security import encrypt, verify_password
from app.integrations.payments import (
    ACCOUNT_NUMBER,
    BANK_CODE,
    Bank,
    Payments,
    PaymentsError,
    PaymentsRefused,
)
from app.modules.audit.service import record
from app.modules.email.service import Enqueue, queue_email
from app.modules.payouts.models import PayoutAccount
from app.modules.users.models import User

logger = logging.getLogger("afterglow.payouts")

BANKS_KEY = "payouts:banks"
BANKS_SECONDS = 6 * 60 * 60
RESOLVE_KEY = "payouts:resolve:"
RESOLVE_SECONDS = 15 * 60

UNAVAILABLE = ("PAYOUTS_UNAVAILABLE", "Payouts aren't set up yet.", 503)
PROVIDER_DOWN = ("PAYMENTS_PROVIDER_DOWN", "Paystack didn't answer. Try again shortly.", 502)


def now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Resolved:
    token: str
    bank_code: str
    bank_name: str
    last4: str
    account_name: str


def need(payments: Payments | None) -> Payments:
    if payments is None:
        raise AppError(*UNAVAILABLE)
    return payments


async def banks(redis: Redis, payments: Payments | None) -> list[Bank]:
    client = need(payments)
    cached = await redis.get(BANKS_KEY)
    if cached:
        return [Bank(**row) for row in json.loads(cached)]
    try:
        rows = await client.banks()
    except PaymentsError as exc:
        raise AppError(*PROVIDER_DOWN) from exc
    rows.sort(key=lambda b: b.name.lower())
    await redis.set(
        BANKS_KEY, json.dumps([{"name": b.name, "code": b.code} for b in rows]), ex=BANKS_SECONDS
    )
    return rows


async def resolve(
    redis: Redis, payments: Payments | None, user: User, bank_code: str, account_number: str
) -> Resolved:
    client = need(payments)
    errors = {}
    if not BANK_CODE.fullmatch(bank_code):
        errors["bank_code"] = "Choose your bank."
    if not ACCOUNT_NUMBER.fullmatch(account_number):
        errors["account_number"] = "Enter the 10-digit account number (NUBAN)."
    if errors:
        raise field_errors(errors)
    bank = next((b for b in await banks(redis, payments) if b.code == bank_code), None)
    if bank is None:
        raise field_errors({"bank_code": "Choose your bank."})
    try:
        name = await client.resolve_account(account_number, bank_code)
    except PaymentsRefused as exc:
        raise AppError(
            "PAYOUT_ACCOUNT_UNRESOLVED",
            "That bank couldn't find this account number. Check it and try again.",
            422,
        ) from exc
    except PaymentsError as exc:
        raise AppError(*PROVIDER_DOWN) from exc
    token = secrets.token_urlsafe(24)
    await redis.set(
        RESOLVE_KEY + token,
        json.dumps(
            {
                "user": str(user.id),
                "bank_code": bank_code,
                "bank_name": bank.name,
                "number": account_number,
                "name": name,
            }
        ),
        ex=RESOLVE_SECONDS,
    )
    return Resolved(token, bank_code, bank.name, account_number[-4:], name)


async def current(
    db: AsyncSession, user_id: uuid.UUID
) -> tuple[PayoutAccount | None, PayoutAccount | None]:
    """The active account and the change waiting out its hold, after promoting a change whose
    hold has ended."""
    await promote_due(db, user_id)
    rows = list(
        await db.scalars(
            select(PayoutAccount).where(
                PayoutAccount.user_id == user_id, PayoutAccount.status.in_(("active", "pending"))
            )
        )
    )
    active = next((r for r in rows if r.status == "active"), None)
    pending = next((r for r in rows if r.status == "pending"), None)
    return active, pending


async def promote_due(db: AsyncSession, user_id: uuid.UUID | None = None) -> int:
    """A change whose hold has ended replaces the active account."""
    query = select(PayoutAccount).where(
        PayoutAccount.status == "pending", PayoutAccount.hold_until <= now()
    )
    if user_id is not None:
        query = query.where(PayoutAccount.user_id == user_id)
    due = list(await db.scalars(query.with_for_update(skip_locked=True)))
    for row in due:
        await db.execute(
            update(PayoutAccount)
            .where(PayoutAccount.user_id == row.user_id, PayoutAccount.status == "active")
            .values(status="replaced", ended_at=now())
        )
        await db.flush()
        row.status, row.activated_at = "active", now()
        await record(
            db,
            actor=None,
            action="payouts.account_activated",
            target_type="payout_account",
            target_id=str(row.id),
            details={"user_id": str(row.user_id), "last4": row.last4, "bank": row.bank_name},
        )
    if due:
        await db.commit()
    return len(due)


def usable(
    account: PayoutAccount | None, pending: PayoutAccount | None, at: datetime
) -> str | None:
    """Why payouts can't go to this producer now, or None."""
    if pending is not None:
        return "account_on_hold"
    if account is None:
        return "no_account"
    if account.hold_until is not None and account.hold_until > at:
        return "account_on_hold"
    return None


async def confirm(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    payments: Payments | None,
    enqueue: Enqueue,
    user: User,
    token: str,
    password: str,
) -> PayoutAccount:
    client = need(payments)
    raw = await redis.getdel(RESOLVE_KEY + token) if token else None
    data = json.loads(raw) if raw else None
    if not data or data.get("user") != str(user.id):
        raise AppError(
            "PAYOUT_RESOLVE_EXPIRED", "Look the account up again: that check has expired.", 409
        )
    if user.password_hash and not verify_password(password, user.password_hash):
        raise field_errors({"password": "Your password is not right."})
    try:
        recipient = await client.create_recipient(
            name=data["name"], account_number=data["number"], bank_code=data["bank_code"]
        )
    except PaymentsRefused as exc:
        raise AppError(
            "PAYOUT_ACCOUNT_UNRESOLVED", "Paystack wouldn't accept this account for transfers.", 422
        ) from exc
    except PaymentsError as exc:
        raise AppError(*PROVIDER_DOWN) from exc
    active, pending = await current(db, user.id)
    at = now()
    if pending is not None:
        pending.status, pending.ended_at = "cancelled", at
        await db.flush()
    hold = timedelta(hours=settings.payout_account_hold_hours)
    first = active is None
    # A first account added with the password is used at once; anything else waits (D-116).
    immediate = first and bool(user.password_hash)
    row = PayoutAccount(
        user_id=user.id,
        bank_code=data["bank_code"],
        bank_name=data["bank_name"],
        account_number_enc=encrypt(settings.data_encryption_key, data["number"]),
        last4=data["number"][-4:],
        account_name=data["name"],
        recipient_code=recipient.code,
        status="active" if first else "pending",
        hold_until=None if immediate or hold.total_seconds() == 0 else at + hold,
        activated_at=at if first else None,
    )
    db.add(row)
    await db.flush()
    await record(
        db,
        actor=user.id,
        action="payouts.account_added" if first else "payouts.account_change_requested",
        target_type="payout_account",
        target_id=str(row.id),
        details={
            "bank": row.bank_name,
            "last4": row.last4,
            "hold_until": row.hold_until.isoformat() if row.hold_until else None,
        },
    )
    starts = row.hold_until or at
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template="payout_account_changed",
        priority="security",
        context={
            "name": user.display_name,
            "account": f"{row.bank_name} ••{row.last4} ({row.account_name})",
            "from": starts.astimezone(ZoneInfo(settings.payout_timezone)).strftime(
                "%-d %b %Y, %H:%M"
            ),
            "link": f"{settings.public_web_url}/studio/payouts",
        },
        enqueue=enqueue,
    )
    await db.refresh(row)
    return row


async def cancel_change(db: AsyncSession, user: User) -> None:
    _active, pending = await current(db, user.id)
    if pending is None:
        raise AppError("PAYOUT_NO_PENDING_CHANGE", "There's no change waiting.", 404)
    pending.status, pending.ended_at = "cancelled", now()
    await record(
        db,
        actor=user.id,
        action="payouts.account_change_cancelled",
        target_type="payout_account",
        target_id=str(pending.id),
        details={"last4": pending.last4},
    )
    await db.commit()
