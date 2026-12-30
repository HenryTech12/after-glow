"""Paystack Transfers for approved payout lines (D-117).

A transfer is never sent twice:
- each line has at most one live transfer (a unique index), with a fixed reference;
- before the call, the row is marked "unknown" and committed, so a crash or a lost answer
  leaves a row that is read back by reference before anything else is tried;
- Paystack itself refuses a reference it has seen.

A transfer Paystack reports as failed or reversed is retried with the next attempt (a new
reference) up to PAYOUT_TRANSFER_ATTEMPTS; after the last one the amount returns to the
producer's balance. Webhooks are only a hint: the outcome is read from Paystack's API.
"""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.integrations.payments import Payments, PaymentsError, PaymentsRefused, RemoteTransfer
from app.modules.audit.service import record
from app.modules.billing.prices import naira
from app.modules.email.service import Enqueue, queue_email
from app.modules.payouts import accounts
from app.modules.payouts.models import LedgerEntry, PayoutLine, PayoutRun, PayoutTransfer
from app.modules.payouts.runs import TransferQueue, reference_for, release_due
from app.modules.users.models import User

logger = logging.getLogger("afterglow.payouts")

DONE = ("success", "failed", "reversed")
# Paystack statuses that mean the money is on its way, or waiting on Paystack.
IN_FLIGHT = ("pending", "otp", "received", "processing", "queued")
FAILED = ("failed", "reversed", "abandoned", "blocked", "rejected")


def now() -> datetime:
    return datetime.now(UTC)


async def _lock(db: AsyncSession, transfer_id: uuid.UUID) -> PayoutTransfer | None:
    return await db.scalar(
        select(PayoutTransfer)
        .where(PayoutTransfer.id == transfer_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def send(
    db: AsyncSession,
    settings: Settings,
    payments: Payments,
    enqueue: Enqueue,
    queue: TransferQueue,
    transfer_id: uuid.UUID,
) -> str:
    t = await _lock(db, transfer_id)
    if t is None:
        return "missing"
    if t.status == "unknown":
        # A call may have reached Paystack: read it back before trying again.
        try:
            remote = await payments.verify_transfer(t.reference)
        except PaymentsRefused as exc:
            if exc.status_code != 404:
                await db.commit()
                return "unknown"
            remote = None
        except PaymentsError:
            await db.commit()
            return "unknown"
        if remote is not None:
            return await apply(db, settings, enqueue, queue, t, remote)
    elif t.status != "queued":
        await db.commit()
        return t.status
    line = await db.get(PayoutLine, t.line_id)
    assert line is not None
    if line.producer_id is not None:
        active, pending = await accounts.current(db, line.producer_id)
        t = await _lock(db, transfer_id)
        assert t is not None
        if (
            accounts.usable(active, pending, now()) is not None
            or active is None
            or active.recipient_code != t.recipient_code
        ):
            t.status, t.failure = "failed", "The payout account changed before sending."
            return await _finish_failed(db, settings, enqueue, queue, t, retry=False)
    t.status, t.updated_at = "unknown", now()
    await db.commit()
    run = await db.get(PayoutRun, line.run_id)
    month = f"{run.month:%B %Y}" if run else ""
    try:
        remote = await payments.transfer(
            amount=t.amount_kobo,
            recipient=t.recipient_code,
            reference=t.reference,
            reason=f"Afterglow earnings {month}".strip(),
        )
    except PaymentsRefused as exc:
        # Paystack answered no (an empty balance, a bad recipient): nothing was sent.
        t = await _lock(db, transfer_id)
        assert t is not None
        t.status, t.failure = "failed", str(exc)[:200]
        return await _finish_failed(db, settings, enqueue, queue, t, retry=True)
    except PaymentsError:
        logger.warning("payout_transfer_unanswered", extra={"reference": t.reference})
        return "unknown"
    t = await _lock(db, transfer_id)
    assert t is not None
    return await apply(db, settings, enqueue, queue, t, remote)


async def apply(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    queue: TransferQueue,
    t: PayoutTransfer,
    remote: RemoteTransfer,
) -> str:
    if t.status in DONE:
        await db.commit()
        return t.status
    if remote.amount and remote.amount != t.amount_kobo:
        logger.error("payout_transfer_amount_mismatch", extra={"reference": t.reference})
    t.transfer_code = remote.transfer_code or t.transfer_code
    t.updated_at = now()
    status = remote.status.lower()
    if status == "success":
        t.status, t.completed_at = "success", now()
        await _audit(db, t, "payouts.transfer_succeeded")
        await _email(db, settings, enqueue, t, "payout_sent")
        await db.commit()
        return "success"
    if status in FAILED:
        t.status = "reversed" if status == "reversed" else "failed"
        t.failure = (remote.reason or status)[:200]
        return await _finish_failed(db, settings, enqueue, queue, t, retry=True)
    if status == "otp":
        logger.error("payout_transfer_needs_otp", extra={"reference": t.reference})
    t.status = "otp" if status == "otp" else "pending"
    await _audit(db, t, "payouts.transfer_sent")
    await db.commit()
    return t.status


async def _finish_failed(
    db: AsyncSession,
    settings: Settings,
    enqueue: Enqueue,
    queue: TransferQueue,
    t: PayoutTransfer,
    *,
    retry: bool,
) -> str:
    t.completed_at, t.updated_at = now(), now()
    await _audit(db, t, "payouts.transfer_failed")
    line = await db.get(PayoutLine, t.line_id)
    assert line is not None
    if retry and t.attempt < settings.payout_transfer_attempts:
        run = await db.get(PayoutRun, line.run_id)
        assert run is not None
        await db.flush()
        nxt = PayoutTransfer(
            line_id=line.id,
            attempt=t.attempt + 1,
            reference=reference_for(run, line, t.attempt + 1),
            amount_kobo=t.amount_kobo,
            recipient_code=t.recipient_code,
            status="queued",
        )
        db.add(nxt)
        await db.flush()
        # The payout entry follows the live attempt.
        entry = await db.scalar(select(LedgerEntry).where(LedgerEntry.transfer_id == t.id))
        if entry is not None:
            entry.transfer_id = nxt.id
        await _audit(db, nxt, "payouts.transfer_retry_queued")
        await db.commit()
        queue(str(nxt.id))
        return "retrying"
    if line.producer_id is not None:
        db.add(
            LedgerEntry(
                producer_id=line.producer_id,
                kind="payout_returned",
                amount_kobo=t.amount_kobo,
                run_id=line.run_id,
                transfer_id=t.id,
            )
        )
    await _audit(db, t, "payouts.transfer_returned_to_balance")
    await _email(db, settings, enqueue, t, "payout_failed")
    await db.commit()
    return t.status


async def _audit(db: AsyncSession, t: PayoutTransfer, action: str) -> None:
    await record(
        db,
        actor=None,
        action=action,
        target_type="payout_transfer",
        target_id=str(t.id),
        details={
            "reference": t.reference,
            "attempt": t.attempt,
            "amount_kobo": t.amount_kobo,
            "status": t.status,
            "failure": t.failure,
        },
    )


async def _email(
    db: AsyncSession, settings: Settings, enqueue: Enqueue, t: PayoutTransfer, template: str
) -> None:
    line = await db.get(PayoutLine, t.line_id)
    if line is None or line.producer_id is None:
        return
    user = await db.get(User, line.producer_id)
    run = await db.get(PayoutRun, line.run_id)
    if user is None or run is None:
        return
    await db.flush()
    await queue_email(
        db,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template=template,
        priority="party",
        context={
            "name": user.display_name,
            "amount": naira(t.amount_kobo),
            "month": f"{run.month:%B %Y}",
            "account": f"{line.bank_name or 'your bank'} ••{line.account_last4 or ''}",
            "reference": t.reference,
            "link": f"{settings.public_web_url}/studio/payouts",
        },
        enqueue=enqueue,
    )


async def on_webhook(
    db: AsyncSession,
    settings: Settings,
    payments: Payments,
    enqueue: Enqueue,
    queue: TransferQueue,
    data: dict[str, Any],
) -> str:
    """transfer.success / failed / reversed: confirmed against Paystack before anything moves."""
    reference = data.get("reference")
    if not isinstance(reference, str):
        return "ignored"
    tid = await db.scalar(select(PayoutTransfer.id).where(PayoutTransfer.reference == reference))
    if tid is None:
        return "unknown_transfer"
    remote = await payments.verify_transfer(reference)
    t = await _lock(db, tid)
    assert t is not None
    return f"transfer_{await apply(db, settings, enqueue, queue, t, remote)}"


async def tick(
    db: AsyncSession,
    settings: Settings,
    payments: Payments | None,
    enqueue: Enqueue,
    queue: TransferQueue,
) -> dict[str, int]:
    """Every few minutes: promote account changes whose hold ended, release due reserves,
    send transfers left queued or unanswered, and read back ones still in flight (in case a
    webhook was lost)."""
    out = {
        "accounts": await accounts.promote_due(db),
        "reserves": await release_due(db),
        "sent": 0,
        "checked": 0,
    }
    if payments is None:
        return out
    stale = now() - timedelta(minutes=2)
    waiting = list(
        await db.scalars(
            select(PayoutTransfer.id).where(
                PayoutTransfer.status.in_(("queued", "unknown")),
                PayoutTransfer.updated_at < stale,
            )
        )
    )
    await db.commit()
    for tid in waiting:
        await send(db, settings, payments, enqueue, queue, tid)
        out["sent"] += 1
    flying = list(
        await db.scalars(
            select(PayoutTransfer).where(
                PayoutTransfer.status.in_(("pending", "otp")),
                PayoutTransfer.updated_at < now() - timedelta(minutes=15),
            )
        )
    )
    await db.commit()
    for t in flying:
        try:
            remote = await payments.verify_transfer(t.reference)
        except PaymentsError:
            continue
        locked = await _lock(db, t.id)
        if locked is not None:
            await apply(db, settings, enqueue, queue, locked, remote)
            out["checked"] += 1
    return out
