"""Payments (D-107): checkout, verification, webhooks, fulfilment, receipts, cancel, refunds.

The rule for money is that nothing the browser says is believed. A checkout makes a pending
row with our own reference and the price we decided; Paystack's page takes the payment; then,
whether the browser comes back (POST /billing/verify, reference only) or Paystack's webhook
arrives first, the same `settle` reads the transaction back from Paystack's API and fulfils
only if Paystack says it succeeded for exactly that amount in naira. Both paths may run, in
either order, any number of times: the payment row is locked and fulfilled once.

A webhook proves itself with its HMAC-SHA512 signature over the raw body, and is still only a
prompt: its contents are never acted on before the API confirms them. Each one is recorded by
the SHA-256 of its body, so a resent webhook does nothing twice.
"""

import hashlib
import json
import logging
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.integrations.payments import (
    ONE_OFF_CHANNELS,
    SUBSCRIPTION_CHANNELS,
    Payments,
    PaymentsError,
    RemoteRefund,
    Transaction,
    signature_ok,
)
from app.modules.audit.service import record
from app.modules.billing import prices
from app.modules.billing import subscriptions as subs
from app.modules.billing.models import BillingPlan, Payment, PaymentEvent, Refund, Subscription
from app.modules.billing.schemas import (
    BillingMe,
    CheckoutIn,
    CheckoutOut,
    Offers,
    PaymentOut,
    PremiumOffer,
    RefundIn,
    RefundOut,
    SubscriptionOut,
    TicketOut,
)
from app.modules.catalogue import availability as rule
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Title
from app.modules.email.service import Enqueue, queue_email
from app.modules.parties.models import Party
from app.modules.premieres import service as premieres
from app.modules.premieres.models import Premiere, PremiereTicket
from app.modules.users.models import User

logger = logging.getLogger("afterglow.billing")

UNAVAILABLE = ("PAYMENTS_UNAVAILABLE", "Payments are not available right now.", 503)
PROVIDER_DOWN = (
    "PAYMENTS_PROVIDER_ERROR",
    "We couldn't reach the payment service. Try again.",
    502,
)
BENEFITS = ["No ads", "HD up to 1080p", "Downloads when they arrive"]
CHANNEL_NAMES = {"card": "card", "bank_transfer": "bank transfer", "ussd": "USSD", "bank": "bank"}


def now() -> datetime:
    return datetime.now(UTC)


def new_reference() -> str:
    return f"AG{secrets.token_hex(12)}"


def offers(settings: Settings, payments: Payments | None) -> Offers:
    bp = prices.rate_bp(settings)
    items = []
    for interval in ("monthly", "yearly"):
        price = prices.premium_price_kobo(settings, interval)
        items.append(
            PremiumOffer(
                interval=interval,
                price_kobo=price,
                vat_kobo=prices.split(price, bp).vat_kobo,
                days=prices.INTERVAL_DAYS[interval],
            )
        )
    return Offers(
        available=payments is not None,
        vat_rate_pct=settings.vat_rate_pct,
        premium=items,
        renewing_channels=list(SUBSCRIPTION_CHANNELS),
        one_period_channels=list(ONE_OFF_CHANNELS),
        benefits=BENEFITS,
        free_max_height=settings.free_max_height,
        premium_max_height=settings.premium_max_height,
        grace_days=settings.billing_grace_days,
    )


async def _plan(
    db: AsyncSession, payments: Payments, interval: str, amount: int, brand: str
) -> str:
    """The Paystack plan for this price, made the first time it is sold. A price change makes
    a new plan; subscribers already on the old one keep their price."""
    row = await db.get(BillingPlan, (interval, amount))
    if row is not None:
        return row.plan_code
    code = await payments.create_plan(
        name=f"{brand} Premium {interval} {prices.naira(amount)}",
        amount=amount,
        interval=prices.PAYSTACK_INTERVAL[interval],
    )
    await db.execute(
        insert(BillingPlan)
        .values(interval=interval, amount_kobo=amount, plan_code=code)
        .on_conflict_do_nothing()
    )
    await db.flush()
    row = await db.get(BillingPlan, (interval, amount), populate_existing=True)
    assert row is not None
    return row.plan_code


async def _ticket_title(
    db: AsyncSession, key: str, scope: Scope, at: datetime
) -> tuple[Title, Premiere]:
    title = await catalogue.find_title(db, key)
    if title is None:
        raise AppError("TITLE_NOT_FOUND", "We couldn't find that title.", 404)
    problem = rule.problem(await catalogue.facts(db, title, scope.territory), scope, at)
    if problem == rule.NOT_FOUND:
        raise AppError("TITLE_NOT_FOUND", "We couldn't find that title.", 404)
    if problem is not None:
        raise AppError(problem, "This title isn't available to this profile.", 403)
    p = await db.get(Premiere, title.id)
    if p is None or premieres.state_of(p, at) == "over":
        raise AppError("PREMIERE_NOT_ON_SALE", "Tickets aren't on sale for this title.", 409)
    return title, p


@dataclass
class Draft:
    purpose: str
    amount: int
    interval: str | None = None
    renews: bool = False
    title_id: str | None = None
    party_id: str | None = None
    seats: int | None = None
    plan_code: str | None = None


async def checkout(
    db: AsyncSession,
    settings: Settings,
    payments: Payments | None,
    user: User,
    scope: Scope,
    body: CheckoutIn,
    idempotency_key: str | None,
) -> CheckoutOut:
    if payments is None:
        raise AppError(*UNAVAILABLE)
    if user.email_verified_at is None:
        raise AppError("EMAIL_NOT_VERIFIED", "Verify your email before paying.", 403)
    if idempotency_key:
        earlier = await db.scalar(
            select(Payment).where(
                Payment.user_id == user.id, Payment.idempotency_key == idempotency_key
            )
        )
        if earlier is not None:
            if earlier.authorization_url is None:
                raise AppError(*PROVIDER_DOWN)
            return _checkout_out(earlier)
    at = now()
    if body.item in ("premium_monthly", "premium_yearly"):
        interval = "monthly" if body.item == "premium_monthly" else "yearly"
        current = await subs.live(db, user.id)
        if current is not None and current.renews and current.status in ("active", "past_due"):
            raise AppError("ALREADY_PREMIUM", "Premium already renews on this account.", 409)
        amount = prices.premium_price_kobo(settings, interval)
        draft = Draft("premium", amount, interval=interval, renews=body.renew)
        if body.renew:
            try:
                draft.plan_code = await _plan(db, payments, interval, amount, settings.brand_name)
            except PaymentsError as exc:
                logger.warning("paystack_plan_failed", extra={"error": str(exc)})
                raise AppError(*PROVIDER_DOWN) from exc
    else:
        assert body.title is not None
        title, p = await _ticket_title(db, body.title, scope, at)
        await premieres.refuse_blocked(db, user.id)
        if body.item == "ticket":
            if await premieres.ticket(db, user.id, title.id, at) is not None:
                raise AppError("TICKET_HELD", "You already have a ticket for this premiere.", 409)
            draft = Draft("ticket", p.price_kobo, title_id=title.id)
        else:
            assert body.party_id is not None
            assert body.seats is not None
            party = await db.get(Party, body.party_id) if len(body.party_id) <= 24 else None
            if party is None or party.host_user_id != user.id:
                raise AppError("PARTY_NOT_FOUND", "Only the host can buy tickets for a party.", 404)
            if party.title_id != title.id or party.ended_at or party.cancelled_at:
                raise AppError("PARTY_NOT_FOUND", "That party isn't showing this premiere.", 404)
            draft = Draft(
                "party_tickets",
                p.price_kobo * body.seats,
                title_id=title.id,
                party_id=party.id,
                seats=body.seats,
            )
    split = prices.split(draft.amount, prices.rate_bp(settings))
    payment = Payment(
        reference=new_reference(),
        user_id=user.id,
        idempotency_key=idempotency_key,
        purpose=draft.purpose,
        status="pending",
        interval=draft.interval,
        renews=draft.renews,
        title_id=draft.title_id,
        party_id=draft.party_id,
        seats=draft.seats,
        amount_kobo=split.amount_kobo,
        vat_rate_bp=split.vat_rate_bp,
        vat_kobo=split.vat_kobo,
        net_kobo=split.net_kobo,
        currency="NGN",
        plan_code=draft.plan_code,
        provider=payments.name,
    )
    db.add(payment)
    await db.commit()
    try:
        started = await payments.initialize(
            email=user.email,
            amount=payment.amount_kobo,
            reference=payment.reference,
            callback_url=settings.payments_return_url,
            channels=list(SUBSCRIPTION_CHANNELS if draft.renews else ONE_OFF_CHANNELS),
            metadata={"payment_id": str(payment.id), "purpose": payment.purpose},
            plan=draft.plan_code,
        )
    except PaymentsError as exc:
        payment.status, payment.failure = "failed", "checkout could not start"
        await db.commit()
        logger.warning("paystack_initialize_failed", extra={"error": str(exc)})
        raise AppError(*PROVIDER_DOWN) from exc
    payment.authorization_url = started.authorization_url
    await db.commit()
    return _checkout_out(payment)


def _checkout_out(p: Payment) -> CheckoutOut:
    assert p.authorization_url is not None
    return CheckoutOut(
        reference=p.reference,
        authorization_url=p.authorization_url,
        amount_kobo=p.amount_kobo,
        vat_kobo=p.vat_kobo,
        status=p.status,
    )


def item_name(p: Payment, title: str | None) -> str:
    if p.purpose in ("premium", "premium_renewal"):
        length = "monthly" if p.interval == "monthly" else "yearly"
        kind = "renewal" if p.purpose == "premium_renewal" else ""
        return " ".join(x for x in ("Premium", length, kind) if x)
    if p.purpose == "party_tickets":
        return f"{p.seats} premiere tickets for {title or 'a title'}"
    return f"Premiere ticket for {title or 'a title'}"


async def _receipt(db: AsyncSession, settings: Settings, enqueue: Enqueue, p: Payment) -> None:
    if p.user_id is None or p.receipt_sent_at is not None:
        return
    user = await db.get(User, p.user_id)
    if user is None:
        return
    title = await db.get(Title, p.title_id) if p.title_id else None
    p.receipt_sent_at = now()
    paid = p.paid_at or now()
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template="payment_receipt",
        priority="party",
        context={
            "name": user.display_name,
            "item": item_name(p, title.title if title else None),
            "amount": prices.naira(p.amount_kobo),
            "vat": prices.naira(p.vat_kobo),
            "vat_rate": f"{p.vat_rate_bp / 100:g}%",
            "date": paid.strftime("%d %b %Y"),
            "channel": CHANNEL_NAMES.get(p.channel or "", p.channel or "Paystack"),
            "reference": p.reference,
            "link": f"{settings.public_web_url}/settings#membership",
        },
        enqueue=enqueue,
    )


def _matches(p: Payment, tx: Transaction) -> bool:
    return tx.status == "success" and tx.amount == p.amount_kobo and tx.currency == "NGN"


async def settle(
    db: AsyncSession,
    settings: Settings,
    payments: Payments,
    enqueue: Enqueue,
    reference: str,
) -> Payment | None:
    """Reads one of our payments back from Paystack and fulfils it once. None if the reference
    isn't ours."""
    p = await db.scalar(select(Payment).where(Payment.reference == reference))
    if p is None:
        return None
    if p.status == "success":
        return p
    tx = await payments.verify(reference)
    p = await db.scalar(
        select(Payment)
        .where(Payment.id == p.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert p is not None
    if p.status == "success":
        await db.commit()
        return p
    p.verified_at = now()
    if tx.status in ("failed", "abandoned", "reversed"):
        p.status = "failed" if tx.status != "abandoned" else "abandoned"
        p.failure = f"paystack: {tx.status}"
        await db.commit()
        return p
    if tx.status != "success":
        await db.commit()
        return p
    if not _matches(p, tx):
        # Paid, but not what we asked for: never fulfil. Flag it for an editor to refund.
        p.status, p.failure = "failed", f"amount mismatch: paid {tx.amount} {tx.currency}"
        p.provider_id, p.channel = tx.provider_id or None, tx.channel
        logger.error("payment_amount_mismatch", extra={"reference": reference})
        await db.commit()
        return p
    p.status = "success"
    p.paid_at = tx.paid_at or now()
    p.provider_id = tx.provider_id or None
    p.channel = tx.channel
    p.fees_kobo = min(tx.fees, p.amount_kobo)
    await _fulfil(db, settings, p, tx)
    await db.flush()
    await _receipt(db, settings, enqueue, p)
    await db.commit()
    return p


async def _fulfil(db: AsyncSession, settings: Settings, p: Payment, tx: Transaction) -> None:
    if p.purpose == "premium":
        await subs.start(db, p, tx.customer_code)
    elif p.purpose == "ticket":
        premiere = await db.get(Premiere, p.title_id) if p.title_id else None
        if premiere is None:
            # Paid for a premiere since withdrawn: keep the money traceable, grant the window
            # it would have had so the buyer still gets what they paid for.
            logger.warning("ticket_without_premiere", extra={"reference": p.reference})
            paid = p.paid_at or now()
            db.add(
                PremiereTicket(
                    user_id=p.user_id,
                    title_id=p.title_id,
                    source="purchase",
                    payment_id=p.id,
                    starts_at=paid,
                    ends_at=paid + timedelta(hours=settings.premiere_ticket_default_hours),
                )
            )
        else:
            premieres.issue(db, premiere, p)
    elif p.purpose == "party_tickets":
        premieres.pack(db, p)


async def verify(
    db: AsyncSession,
    settings: Settings,
    payments: Payments | None,
    enqueue: Enqueue,
    user: User,
    reference: str,
) -> PaymentOut:
    if payments is None:
        raise AppError(*UNAVAILABLE)
    p = await db.scalar(
        select(Payment).where(Payment.reference == reference, Payment.user_id == user.id)
    )
    if p is None:
        raise AppError("PAYMENT_NOT_FOUND", "We couldn't find that payment.", 404)
    try:
        settled = await settle(db, settings, payments, enqueue, reference)
    except PaymentsError as exc:
        logger.warning("paystack_verify_failed", extra={"error": str(exc)})
        raise AppError(*PROVIDER_DOWN) from exc
    assert settled is not None
    return await payment_out(db, settled)


async def payment_out(db: AsyncSession, p: Payment) -> PaymentOut:
    title = await db.get(Title, p.title_id) if p.title_id else None
    return PaymentOut(
        id=str(p.id),
        reference=p.reference,
        purpose=p.purpose,
        status=p.status,
        item=item_name(p, title.title if title else None),
        amount_kobo=p.amount_kobo,
        vat_kobo=p.vat_kobo,
        vat_rate_pct=p.vat_rate_bp / 100,
        channel=p.channel,
        created_at=p.created_at,
        paid_at=p.paid_at,
        refunded_kobo=p.refunded_kobo,
        refund_state=p.refund_state,
        title_slug=title.slug if title else None,
    )


# --- Renewals and subscription events -------------------------------------------------------


async def _renewal(db: AsyncSession, settings: Settings, enqueue: Enqueue, tx: Transaction) -> str:
    """A charge we didn't start: Paystack renewing a subscription. Recorded and the period
    extended only if it is a successful naira charge on a renewing subscription we know."""
    if tx.status != "success" or tx.currency != "NGN" or not tx.customer_code or not tx.plan_code:
        return "ignored"
    sub = await db.scalar(
        select(Subscription)
        .where(
            Subscription.customer_code == tx.customer_code,
            Subscription.renews.is_(True),
            Subscription.status.in_(subs.LIVE),
        )
        .with_for_update()
    )
    if sub is None:
        logger.warning("renewal_unknown_subscription", extra={"reference": tx.reference})
        return "unknown_subscription"
    split = prices.split(tx.amount, prices.rate_bp(settings))
    paid = tx.paid_at or now()
    result = await db.execute(
        insert(Payment)
        .values(
            id=uuid.uuid4(),
            reference=tx.reference,
            user_id=sub.user_id,
            purpose="premium_renewal",
            status="success",
            interval=sub.interval,
            renews=True,
            subscription_id=sub.id,
            amount_kobo=split.amount_kobo,
            vat_rate_bp=split.vat_rate_bp,
            vat_kobo=split.vat_kobo,
            net_kobo=split.net_kobo,
            currency="NGN",
            plan_code=tx.plan_code,
            provider="paystack",
            provider_id=tx.provider_id or None,
            channel=tx.channel,
            fees_kobo=min(tx.fees, split.amount_kobo),
            paid_at=paid,
            verified_at=now(),
            refund_state="none",
            refunded_kobo=0,
        )
        .on_conflict_do_nothing(index_elements=["reference"])
        .returning(Payment.id)
    )
    new_id = result.scalar_one_or_none()
    if new_id is None:
        return "duplicate"
    period = timedelta(days=prices.INTERVAL_DAYS[sub.interval])
    sub.current_period_end = max(sub.current_period_end, paid) + period
    sub.status, sub.grace_until, sub.updated_at = "active", None, now()
    payment = await db.get(Payment, new_id)
    assert payment is not None
    await db.flush()
    await _receipt(db, settings, enqueue, payment)
    return "renewed"


def _subscription_code(data: dict[str, Any]) -> str | None:
    code = data.get("subscription_code")
    if isinstance(code, str) and code:
        return code
    nested = data.get("subscription")
    if isinstance(nested, dict):
        inner = nested.get("subscription_code")
        if isinstance(inner, str) and inner:
            return inner
    return None


async def _subscription_event(
    db: AsyncSession, settings: Settings, payments: Payments, enqueue: Enqueue, code: str
) -> str:
    remote = await payments.subscription(code)
    sub = await subs.find_for_remote(db, remote)
    if sub is None:
        return "unknown_subscription"
    outcome = subs.apply_remote(sub, remote, settings)
    if outcome == "past_due" and sub.grace_until is not None:
        user = await db.get(User, sub.user_id)
        if user is not None:
            await db.flush()
            await queue_email(
                db,
                user_id=user.id,
                to=user.email,
                name=user.display_name,
                template="renewal_failed",
                priority="party",
                context={
                    "name": user.display_name,
                    "grace_until": sub.grace_until.strftime("%d %b %Y"),
                    "link": f"{settings.public_web_url}/settings#membership",
                },
                enqueue=enqueue,
            )
    return outcome


async def _refund_event(
    db: AsyncSession, settings: Settings, payments: Payments, enqueue: Enqueue, provider_id: str
) -> str:
    row = await db.scalar(select(Refund).where(Refund.provider_id == provider_id).with_for_update())
    if row is None:
        return "unknown_refund"
    remote = await payments.fetch_refund(provider_id)
    return await apply_refund(db, settings, enqueue, row, remote)


async def apply_refund(
    db: AsyncSession, settings: Settings, enqueue: Enqueue, row: Refund, remote: RemoteRefund
) -> str:
    if row.status != "pending":
        return "unchanged"
    if remote.status == "processed":
        p = await db.scalar(select(Payment).where(Payment.id == row.payment_id).with_for_update())
        assert p is not None
        row.status, row.processed_at = "processed", now()
        p.refunded_kobo = min(p.amount_kobo, p.refunded_kobo + row.amount_kobo)
        p.refund_state = "full" if p.refunded_kobo >= p.amount_kobo else "partial"
        await db.flush()
        user = await db.get(User, p.user_id) if p.user_id else None
        if user is not None:
            title = await db.get(Title, p.title_id) if p.title_id else None
            await queue_email(
                db,
                user_id=user.id,
                to=user.email,
                name=user.display_name,
                template="payment_refund",
                priority="party",
                context={
                    "name": user.display_name,
                    "amount": prices.naira(row.amount_kobo),
                    "item": item_name(p, title.title if title else None),
                    "reference": p.reference,
                    "link": f"{settings.public_web_url}/settings#membership",
                },
                enqueue=enqueue,
            )
        return "refunded"
    if remote.status == "failed":
        row.status, row.processed_at = "failed", now()
        p = await db.scalar(select(Payment).where(Payment.id == row.payment_id).with_for_update())
        assert p is not None
        if p.refund_state == "pending":
            p.refund_state = "partial" if p.refunded_kobo else "none"
        logger.error("refund_failed", extra={"refund_id": str(row.id)})
        return "refund_failed"
    return "unchanged"


async def webhook(
    db: AsyncSession,
    settings: Settings,
    payments: Payments | None,
    enqueue: Enqueue,
    body: bytes,
    signature: str | None,
    payout_queue: Callable[[str], None] | None = None,
) -> str:
    if payments is None or not settings.paystack_secret_key:
        raise AppError(*UNAVAILABLE)
    if not signature_ok(settings.paystack_secret_key, body, signature):
        raise AppError("WEBHOOK_SIGNATURE_INVALID", "Signature check failed.", 401)
    digest = hashlib.sha256(body).hexdigest()
    if await db.get(PaymentEvent, digest) is not None:
        return "duplicate"
    try:
        event = json.loads(body)
    except ValueError as exc:
        raise AppError("WEBHOOK_BODY_INVALID", "The body is not JSON.", 400) from exc
    name = event.get("event") if isinstance(event, dict) else None
    data = event.get("data") if isinstance(event, dict) else None
    if not isinstance(name, str) or not isinstance(data, dict):
        raise AppError("WEBHOOK_BODY_INVALID", "No event or data.", 400)
    reference = data.get("reference") if isinstance(data.get("reference"), str) else None
    try:
        outcome = await _dispatch(
            db, settings, payments, enqueue, name, data, reference, payout_queue
        )
    except PaymentsError as exc:
        # Paystack retries an unanswered webhook: say we couldn't confirm, record nothing.
        await db.rollback()
        logger.warning("webhook_confirm_failed", extra={"event": name, "error": str(exc)})
        raise AppError(*PROVIDER_DOWN) from exc
    await db.execute(
        insert(PaymentEvent)
        .values(id=digest, event=name[:60], reference=reference, outcome=outcome)
        .on_conflict_do_nothing()
    )
    await db.commit()
    return outcome


async def _dispatch(
    db: AsyncSession,
    settings: Settings,
    payments: Payments,
    enqueue: Enqueue,
    name: str,
    data: dict[str, Any],
    reference: str | None,
    payout_queue: Callable[[str], None] | None = None,
) -> str:
    if name == "charge.success" and reference:
        settled = await settle(db, settings, payments, enqueue, reference)
        if settled is not None:
            return f"payment_{settled.status}"
        tx = await payments.verify(reference)
        return await _renewal(db, settings, enqueue, tx)
    if name.startswith(("subscription.", "invoice.")):
        code = _subscription_code(data)
        if code is None:
            return "ignored"
        return await _subscription_event(db, settings, payments, enqueue, code)
    if name.startswith("transfer."):
        from app.modules.payouts import transfers
        from app.modules.payouts.runs import celery_transfer_queue

        return await transfers.on_webhook(
            db, settings, payments, enqueue, payout_queue or celery_transfer_queue, data
        )
    if name.startswith("refund."):
        rid = data.get("id")
        if isinstance(rid, int | str) and str(rid):
            return await _refund_event(db, settings, payments, enqueue, str(rid))
        return "ignored"
    return "ignored"


# --- The account's own view -----------------------------------------------------------------


async def me(db: AsyncSession, settings: Settings, user: User, profile: Any) -> BillingMe:
    ent = await subs.of(db, settings, user, profile)
    sub = await subs.live(db, user.id)
    rows = list(
        await db.scalars(
            select(Payment)
            .where(Payment.user_id == user.id, Payment.status != "pending")
            .order_by(Payment.created_at.desc())
            .limit(20)
        )
    )
    at = now()
    held = list(
        await db.execute(
            select(PremiereTicket, Title)
            .join(Title, Title.id == PremiereTicket.title_id)
            .where(
                PremiereTicket.user_id == user.id,
                PremiereTicket.revoked_at.is_(None),
                PremiereTicket.ends_at > at,
            )
            .order_by(PremiereTicket.ends_at)
        )
    )
    return BillingMe(
        premium=ent.premium,
        ads=ent.ads,
        max_height=ent.max_height,
        downloads=ent.downloads,
        subscription=_sub_out(sub) if sub else None,
        payments=[await payment_out(db, p) for p in rows],
        tickets=[ticket_out(t, title) for t, title in held],
    )


def ticket_out(t: PremiereTicket, title: Title) -> TicketOut:
    return TicketOut(
        title_slug=title.slug,
        title=title.title,
        starts_at=t.starts_at,
        ends_at=t.ends_at,
        source=t.source,
    )


def _sub_out(sub: Subscription) -> SubscriptionOut:
    return SubscriptionOut(
        interval=sub.interval,
        renews=sub.renews,
        status=sub.status,
        price_kobo=sub.price_kobo,
        current_period_end=sub.current_period_end,
        grace_until=sub.grace_until,
        cancelled_at=sub.cancelled_at,
    )


async def cancel(
    db: AsyncSession, settings: Settings, payments: Payments | None, user: User
) -> SubscriptionOut:
    """Cancel anytime: renewals stop; Premium lasts until the end of the period paid for."""
    sub = await subs.live(db, user.id, lock=True)
    if sub is None:
        raise AppError("NO_SUBSCRIPTION", "This account has no Premium to cancel.", 404)
    if sub.status == "non_renewing" or not sub.renews:
        await db.commit()
        return _sub_out(sub)
    token = subs.email_token(sub, settings)
    if sub.provider_code and token:
        if payments is None:
            raise AppError(*UNAVAILABLE)
        try:
            await payments.disable_subscription(sub.provider_code, token)
        except PaymentsError as exc:
            logger.warning("paystack_disable_failed", extra={"error": str(exc)})
            raise AppError(*PROVIDER_DOWN) from exc
    elif sub.provider_code is None:
        # Paystack hasn't told us the subscription's code yet (it follows the first charge
        # within seconds). Stop it on our side; its first renewal webhook will be refused.
        logger.warning("cancel_before_subscription_code", extra={"subscription": str(sub.id)})
    sub.status, sub.cancelled_at, sub.updated_at = "non_renewing", now(), now()
    await record(
        db,
        actor=user.id,
        action="billing.subscription_cancelled",
        target_type="subscription",
        target_id=str(sub.id),
    )
    await db.commit()
    return _sub_out(sub)


async def expire(db: AsyncSession, settings: Settings) -> int:
    """Ends subscriptions whose paid time is over (hourly). A renewing one gets the grace days
    for a late renewal before it ends; a past-due one ends when its grace does."""
    at = now()
    ended = 0
    grace = timedelta(days=settings.billing_grace_days)
    for sub in await subs.due(db, at):
        if sub.status == "past_due":
            if sub.grace_until is not None and at < sub.grace_until:
                continue
        elif sub.status == "active" and sub.renews and at < sub.current_period_end + grace:
            continue
        sub.status, sub.ended_at, sub.updated_at = "ended", at, at
        ended += 1
    await db.commit()
    return ended


# --- Refunds (editors) ----------------------------------------------------------------------


async def pending_refunds(db: AsyncSession, payment_id: uuid.UUID) -> int:
    total = await db.scalar(
        select(func.coalesce(func.sum(Refund.amount_kobo), 0)).where(
            Refund.payment_id == payment_id, Refund.status == "pending"
        )
    )
    return int(total or 0)


async def refund(
    db: AsyncSession,
    settings: Settings,
    payments: Payments | None,
    actor: User,
    payment_id: uuid.UUID,
    body: RefundIn,
) -> RefundOut:
    if payments is None:
        raise AppError(*UNAVAILABLE)
    p = await db.scalar(select(Payment).where(Payment.id == payment_id).with_for_update())
    if p is None:
        raise AppError("PAYMENT_NOT_FOUND", "We couldn't find that payment.", 404)
    if p.status != "success" and not (
        p.status == "failed" and (p.failure or "").startswith("amount mismatch")
    ):
        raise AppError("PAYMENT_NOT_REFUNDABLE", "Only completed payments can be refunded.", 409)
    left = p.amount_kobo - p.refunded_kobo - await pending_refunds(db, p.id)
    amount = body.amount_kobo or left
    if left <= 0 or amount > left:
        raise AppError(
            "REFUND_TOO_LARGE", f"At most {prices.naira(max(left, 0))} can be refunded.", 409
        )
    try:
        remote = await payments.refund(reference=p.reference, amount=amount, note=body.reason[:200])
    except PaymentsError as exc:
        logger.warning("paystack_refund_failed", extra={"error": str(exc)})
        raise AppError(*PROVIDER_DOWN) from exc
    row = Refund(
        payment_id=p.id,
        amount_kobo=amount,
        reason=body.reason,
        end_access=body.end_access,
        status="pending",
        provider_id=remote.provider_id,
        requested_by=actor.id,
    )
    db.add(row)
    ended: dict[str, Any] = {}
    if body.end_access:
        at = now()
        ended["tickets"] = await premieres.revoke_for(db, p.id, at)
        if p.subscription_id is not None:
            sub = await db.scalar(
                select(Subscription).where(Subscription.id == p.subscription_id).with_for_update()
            )
            if sub is not None and sub.status in subs.LIVE:
                token = subs.email_token(sub, settings)
                if sub.renews and sub.provider_code and token:
                    try:
                        await payments.disable_subscription(sub.provider_code, token)
                    except PaymentsError:
                        logger.warning("refund_disable_failed", extra={"subscription": str(sub.id)})
                sub.status, sub.ended_at, sub.updated_at = "ended", at, at
                ended["premium"] = True
    await db.flush()
    await record(
        db,
        actor=actor.id,
        action="billing.refund_requested",
        target_type="payment",
        target_id=str(p.id),
        details={
            "reference": p.reference,
            "amount_kobo": amount,
            "reason": body.reason,
            "end_access": body.end_access,
            "refund_id": str(row.id),
            **ended,
        },
    )
    await db.commit()
    return refund_out(row)


def refund_out(r: Refund) -> RefundOut:
    return RefundOut(
        id=str(r.id),
        amount_kobo=r.amount_kobo,
        status=r.status,
        reason=r.reason,
        end_access=r.end_access,
        created_at=r.created_at,
        processed_at=r.processed_at,
    )
