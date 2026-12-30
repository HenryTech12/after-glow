"""Billing (P2, D-107 to D-113).

- GET  /billing/offers                         Premium prices (VAT included) and what it gives
- POST /billing/checkout                       start a payment (Idempotency-Key required)
- POST /billing/verify                         the browser is back: read the payment back from
                                               Paystack and fulfil it (reference only)
- GET  /billing/me                             entitlements, subscription, payments, tickets
- POST /billing/subscription/cancel            stop renewals; Premium lasts the period paid
- POST /payments/paystack/webhook              Paystack's events, signature-checked
- GET  /studio/payments                        the ledger, for editors
- POST /studio/payments/{id}/refund            refund all or part, audit-logged
"""

import base64
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from sqlalchemy import and_, func, or_, select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.integrations.payments import Payments
from app.modules.auth.deps import Account, CurrentProfile, CurrentViewer, SignedIn, require_roles
from app.modules.billing import service
from app.modules.billing.models import Payment, Refund
from app.modules.billing.schemas import (
    BillingMe,
    CheckoutIn,
    CheckoutOut,
    Offers,
    PaymentOut,
    RefundIn,
    RefundOut,
    StudioPayment,
    StudioPayments,
    SubscriptionOut,
    VerifyIn,
)
from app.modules.catalogue.router import ViewerScope
from app.modules.email.service import Enqueue
from app.modules.users.models import User

router = APIRouter(prefix=API_PREFIX, tags=["billing"])

CHECKOUT_LIMIT = Limit("billing-checkout", 10, 600)
VERIFY_LIMIT = Limit("billing-verify", 30, 600)
WEBHOOK_MAX_BYTES = 64 * 1024

Editors = Annotated[SignedIn, require_roles("editor")]


def payments_of(request: Request) -> Payments | None:
    value: Payments | None = getattr(request.app.state, "payments", None)
    return value


def enqueue_of(request: Request) -> Enqueue:
    value: Enqueue = request.app.state.email_enqueue
    return value


PaymentsDep = Annotated[Payments | None, Depends(payments_of)]
EnqueueDep = Annotated[Enqueue, Depends(enqueue_of)]


@router.get("/billing/offers", response_model=Offers)
async def offers(settings: AppSettings, payments: PaymentsDep, viewer: CurrentViewer) -> Offers:
    return service.offers(settings, payments)


@router.post("/billing/checkout", response_model=CheckoutOut, status_code=201)
async def checkout(
    body: CheckoutIn,
    account: Account,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    payments: PaymentsDep,
    response: Response,
    idempotency_key: Annotated[str | None, Header(max_length=80)] = None,
) -> CheckoutOut:
    if not idempotency_key:
        raise AppError("IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.", 400)
    await enforce(redis, CHECKOUT_LIMIT, str(account.user.id))
    response.headers["Cache-Control"] = "no-store"
    return await service.checkout(
        db, settings, payments, account.user, scope, body, idempotency_key
    )


@router.post("/billing/verify", response_model=PaymentOut)
async def verify(
    body: VerifyIn,
    account: Account,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    payments: PaymentsDep,
    enqueue: EnqueueDep,
) -> PaymentOut:
    await enforce(redis, VERIFY_LIMIT, str(account.user.id))
    return await service.verify(db, settings, payments, enqueue, account.user, body.reference)


@router.get("/billing/me", response_model=BillingMe)
async def me(
    watching: CurrentProfile, db: DbSession, settings: AppSettings, response: Response
) -> BillingMe:
    response.headers["Cache-Control"] = "no-store"
    return await service.me(db, settings, watching.user, watching.profile)


@router.post("/billing/subscription/cancel", response_model=SubscriptionOut)
async def cancel(
    account: Account, db: DbSession, settings: AppSettings, payments: PaymentsDep
) -> SubscriptionOut:
    return await service.cancel(db, settings, payments, account.user)


@router.post("/payments/paystack/webhook", include_in_schema=True)
async def paystack_webhook(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    payments: PaymentsDep,
    enqueue: EnqueueDep,
    x_paystack_signature: Annotated[str | None, Header(max_length=256)] = None,
) -> dict[str, str]:
    """No session and no CSRF: Paystack calls it. The signature over the raw body is the only
    credential, and even then nothing in the body is acted on before the API confirms it."""
    body = await request.body()
    if len(body) > WEBHOOK_MAX_BYTES:
        raise AppError("WEBHOOK_BODY_INVALID", "The body is too large.", 413)
    outcome = await service.webhook(
        db,
        settings,
        payments,
        enqueue,
        body,
        x_paystack_signature,
        request.app.state.payout_queue,
    )
    return {"status": "ok", "outcome": outcome}


# --- Studio: the ledger and refunds ---------------------------------------------------------


def _cursor(p: Payment) -> str:
    raw = f"{p.created_at.isoformat()}|{p.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _after(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        at, pid = raw.split("|", 1)
        return datetime.fromisoformat(at), uuid.UUID(pid)
    except (ValueError, UnicodeDecodeError) as exc:
        raise AppError("CURSOR_INVALID", "That page cursor isn't valid.", 400) from exc


@router.get("/studio/payments", response_model=StudioPayments)
async def studio_payments(
    editor: Editors,
    db: DbSession,
    response: Response,
    status: Annotated[str | None, Query(pattern=r"^(pending|success|failed|abandoned)$")] = None,
    purpose: Annotated[
        str | None, Query(pattern=r"^(premium|premium_renewal|ticket|party_tickets)$")
    ] = None,
    q: Annotated[str | None, Query(min_length=3, max_length=120)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> StudioPayments:
    response.headers["Cache-Control"] = "no-store"
    query = select(Payment, User).outerjoin(User, User.id == Payment.user_id)
    if status:
        query = query.where(Payment.status == status)
    if purpose:
        query = query.where(Payment.purpose == purpose)
    if q:
        query = query.where(or_(Payment.reference == q, User.email == q))
    if cursor:
        at, pid = _after(cursor)
        query = query.where(
            or_(Payment.created_at < at, and_(Payment.created_at == at, Payment.id < pid))
        )
    result = await db.execute(
        query.order_by(Payment.created_at.desc(), Payment.id.desc()).limit(limit + 1)
    )
    rows = list(result.tuples())
    page = rows[:limit]
    ids = [p.id for p, _ in page]
    refunds: dict[uuid.UUID, list[Refund]] = {}
    if ids:
        for r in await db.scalars(
            select(Refund).where(Refund.payment_id.in_(ids)).order_by(Refund.created_at)
        ):
            refunds.setdefault(r.payment_id, []).append(r)
    items = []
    for p, user in page:
        base = await service.payment_out(db, p)
        pending = sum(r.amount_kobo for r in refunds.get(p.id, []) if r.status == "pending")
        refundable = p.amount_kobo - p.refunded_kobo - pending if p.status == "success" else 0
        items.append(
            StudioPayment(
                **base.model_dump(),
                account=user.display_name if user else None,
                email=user.email if user else None,
                refunds=[service.refund_out(r) for r in refunds.get(p.id, [])],
                refundable_kobo=max(refundable, 0),
            )
        )
    totals_row = (
        await db.execute(
            select(
                func.coalesce(func.sum(Payment.amount_kobo), 0),
                func.coalesce(func.sum(Payment.vat_kobo), 0),
                func.coalesce(func.sum(Payment.net_kobo), 0),
                func.coalesce(func.sum(Payment.refunded_kobo), 0),
                func.count(),
            ).where(Payment.status == "success")
        )
    ).one()
    return StudioPayments(
        items=items,
        next_cursor=_cursor(page[-1][0]) if len(rows) > limit else None,
        totals={
            "gross_kobo": int(totals_row[0]),
            "vat_kobo": int(totals_row[1]),
            "net_kobo": int(totals_row[2]),
            "refunded_kobo": int(totals_row[3]),
            "payments": int(totals_row[4]),
        },
    )


@router.post("/studio/payments/{payment_id}/refund", response_model=RefundOut, status_code=201)
async def studio_refund(
    payment_id: uuid.UUID,
    body: RefundIn,
    editor: Editors,
    db: DbSession,
    settings: AppSettings,
    payments: PaymentsDep,
) -> RefundOut:
    return await service.refund(db, settings, payments, editor.user, payment_id, body)
