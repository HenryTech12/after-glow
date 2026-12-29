"""Premium (D-109): what an account may do, and how a subscription lives.

Entitlements are decided here, on the server, for every playback start and heartbeat, every
ad decision and every Premium screen. Premium means no ads, the HD rung (PREMIUM_MAX_HEIGHT,
which the media edge enforces), and downloads once they are built.

A subscription is one of:

- **renewing** (card): a Paystack subscription. Paystack charges each period; each renewal
  arrives as a webhook, is read back from Paystack and moves `current_period_end` on. A failed
  renewal puts it `past_due`: Premium keeps working until `grace_until` (the period end plus
  BILLING_GRACE_DAYS) while Paystack retries. Cancelling stops the renewals; Premium lasts to
  the end of the period already paid.
- **one period** (bank transfer or USSD, which Paystack can't charge again): Premium for 30 or
  365 days, then it ends. Buying another period while one runs adds to its end.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import decrypt, encrypt
from app.integrations.payments import RemoteSubscription
from app.modules.billing.models import Payment, Subscription
from app.modules.billing.prices import INTERVAL_DAYS
from app.modules.profiles.models import Profile
from app.modules.users.models import User

logger = logging.getLogger("afterglow.billing")

LIVE = ("active", "non_renewing", "past_due")


def now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Entitlements:
    premium: bool
    ads: bool
    max_height: int
    downloads: bool


def premium_now(sub: Subscription | None, at: datetime) -> bool:
    if sub is None or sub.status not in LIVE:
        return False
    if at < sub.current_period_end:
        return True
    return sub.status == "past_due" and sub.grace_until is not None and at < sub.grace_until


async def live(db: AsyncSession, user_id: uuid.UUID, *, lock: bool = False) -> Subscription | None:
    query = select(Subscription).where(
        Subscription.user_id == user_id, Subscription.status.in_(LIVE)
    )
    if lock:
        query = query.with_for_update()
    sub: Subscription | None = await db.scalar(query)
    return sub


async def of(
    db: AsyncSession, settings: Settings, user: User | None, profile: Profile | None = None
) -> Entitlements:
    premium = user is not None and premium_now(await live(db, user.id), now())
    kids = profile is not None and profile.kids
    return Entitlements(
        premium=premium,
        # Never ads to a kids profile (D-111), nor to Premium.
        ads=settings.ads_enabled and not premium and not kids,
        max_height=settings.premium_max_height if premium else settings.free_max_height,
        downloads=premium,
    )


def _period(interval: str) -> timedelta:
    return timedelta(days=INTERVAL_DAYS[interval])


async def start(db: AsyncSession, payment: Payment, customer_code: str | None) -> Subscription:
    """A paid Premium checkout: a new subscription, or a one-period purchase added on."""
    assert payment.user_id is not None
    assert payment.interval is not None
    paid = payment.paid_at or now()
    sub = await live(db, payment.user_id, lock=True)
    if sub is not None and not payment.renews and not sub.renews:
        sub.current_period_end = max(sub.current_period_end, paid) + _period(payment.interval)
        sub.status, sub.grace_until, sub.updated_at = "active", None, now()
    else:
        if sub is not None:
            # A card subscription replaces a one-period pass: the pass's time is not lost.
            carried = max(sub.current_period_end - paid, timedelta(0))
            sub.status, sub.ended_at, sub.updated_at = "ended", now(), now()
            await db.flush()
        else:
            carried = timedelta(0)
        sub = Subscription(
            user_id=payment.user_id,
            interval=payment.interval,
            renews=payment.renews,
            status="active",
            price_kobo=payment.amount_kobo,
            current_period_end=paid + _period(payment.interval) + carried,
            plan_code=payment.plan_code,
            customer_code=customer_code,
            extras={},
        )
        db.add(sub)
    await db.flush()
    payment.subscription_id = sub.id
    return sub


def apply_remote(sub: Subscription, remote: RemoteSubscription, settings: Settings) -> str:
    """Moves a renewing subscription to what Paystack says of it. Returns what changed."""
    sub.provider_code = remote.code
    if remote.customer_code:
        sub.customer_code = remote.customer_code
    if remote.email_token:
        sub.email_token_enc = encrypt(settings.data_encryption_key, remote.email_token)
    sub.updated_at = now()
    if sub.status not in LIVE:
        # Ended (a refund that ended access, or expiry) is final: a late Paystack event for the
        # same subscription must not bring it back.
        return "unchanged"
    status = remote.status
    if status == "active":
        if remote.next_payment_date and remote.next_payment_date > sub.current_period_end:
            sub.current_period_end = remote.next_payment_date
            sub.status, sub.grace_until = "active", None
            return "renewed"
        if (
            sub.status == "past_due"
            and remote.next_payment_date is not None
            and remote.next_payment_date > now()
        ):
            sub.status, sub.grace_until = "active", None
            return "recovered"
        if sub.status == "non_renewing":
            return "unchanged"
        sub.status = "active" if sub.status != "past_due" else sub.status
        return "linked"
    if status == "attention":
        if sub.status != "past_due":
            sub.status = "past_due"
            sub.grace_until = sub.current_period_end + timedelta(days=settings.billing_grace_days)
            return "past_due"
        return "unchanged"
    if status in ("non-renewing", "cancelled", "completed"):
        if sub.status in ("active", "past_due"):
            sub.status = "non_renewing"
            sub.cancelled_at = sub.cancelled_at or now()
            return "not_renewing"
        return "unchanged"
    logger.warning("subscription_status_unknown", extra={"status": status})
    return "unchanged"


def email_token(sub: Subscription, settings: Settings) -> str | None:
    if not sub.email_token_enc:
        return None
    return decrypt(settings.data_encryption_key, sub.email_token_enc)


async def find_for_remote(db: AsyncSession, remote: RemoteSubscription) -> Subscription | None:
    """The local subscription Paystack's speaks of: by its code, else the renewing one waiting
    for its code on the same Paystack customer and plan."""
    sub: Subscription | None = await db.scalar(
        select(Subscription).where(Subscription.provider_code == remote.code).with_for_update()
    )
    if sub is not None or not remote.customer_code:
        return sub
    sub = await db.scalar(
        select(Subscription)
        .where(
            Subscription.customer_code == remote.customer_code,
            Subscription.renews.is_(True),
            Subscription.provider_code.is_(None),
            Subscription.plan_code == remote.plan_code,
        )
        .where(Subscription.status.in_(LIVE))
        .with_for_update()
    )
    return sub


async def due(db: AsyncSession, at: datetime) -> list[Subscription]:
    """Live subscriptions whose paid time (and grace) has run out."""
    rows = await db.scalars(
        select(Subscription)
        .where(Subscription.status.in_(LIVE), Subscription.current_period_end <= at)
        .with_for_update(skip_locked=True)
    )
    return list(rows)
