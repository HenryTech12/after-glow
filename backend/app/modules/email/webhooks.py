"""Brevo's transactional webhook (D-142): bounces, complaints, blocks and unsubscribes.

Brevo does not sign webhook bodies. Its webhook settings take an authentication token, which it
sends on every call as `Authorization: Bearer <token>`; the endpoint compares it in constant
time with BREVO_WEBHOOK_TOKEN and refuses anything else. Batched webhooks send a list of events
instead of one; both are accepted. Events we do not act on are counted and ignored.
"""

import hmac
import json
import logging
from collections import Counter
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.modules.email import suppression
from app.modules.email.models import EmailEvent
from app.modules.users import settings as user_settings
from app.modules.users.models import User

logger = logging.getLogger("afterglow.email")

MAX_BYTES = 256 * 1024
# Brevo names events in snake case in payloads and camel case in its webhook settings; both.
EVENTS: dict[str, suppression.Reason | str] = {
    "hard_bounce": "hard_bounce",
    "hardbounce": "hard_bounce",
    "soft_bounce": "soft_bounce",
    "softbounce": "soft_bounce",
    "invalid_email": "invalid",
    "invalid": "invalid",
    "blocked": "blocked",
    "spam": "spam",
    "complaint": "spam",
    "unsubscribed": "unsubscribed",
    "unsubscribe": "unsubscribed",
}
STATUS = {
    "hard_bounce": "bounced",
    "soft_bounce": "bounced",
    "invalid": "bounced",
    "blocked": "bounced",
    "spam": "complained",
}


def authorised(settings: Settings, header: str | None) -> bool:
    expected = settings.brevo_webhook_token
    if not expected or not header or not header.startswith("Bearer "):
        return False
    return hmac.compare_digest(header.removeprefix("Bearer ").encode(), expected.encode())


def events_of(body: bytes) -> list[dict[str, Any]]:
    try:
        data = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        raise AppError("WEBHOOK_BODY_INVALID", "The body isn’t JSON.", 400) from None
    items = data if isinstance(data, list) else [data]
    if len(items) > 1000 or not all(isinstance(i, dict) for i in items):
        raise AppError("WEBHOOK_BODY_INVALID", "Expected an event or a list of events.", 400)
    return items


async def handle(
    db: AsyncSession, settings: Settings, body: bytes, now: datetime | None = None
) -> dict[str, int]:
    """Applies every event; returns how many of each kind were acted on. Commits."""
    at = now or datetime.now(UTC)
    done: Counter[str] = Counter()
    for event in events_of(body):
        kind = EVENTS.get(str(event.get("event", "")).lower().replace("-", "_"))
        address = event.get("email")
        if kind is None or not isinstance(address, str) or "@" not in address:
            done["ignored"] += 1
            continue
        if kind == "unsubscribed":
            # Someone used an unsubscribe link Brevo added itself: no more non-security email.
            user = (
                await db.scalars(select(User).where(User.email == suppression.normalise(address)))
            ).first()
            if user is not None:
                await user_settings.set_email(
                    db, user.id, dict.fromkeys(user_settings.EMAIL_CATEGORIES, False)
                )
            done["unsubscribed"] += 1
            continue
        stopped = await suppression.record(db, settings, address, kind, now=at)  # type: ignore[arg-type]
        message_id = event.get("message-id") or event.get("message_id")
        if isinstance(message_id, str) and message_id:
            await db.execute(
                update(EmailEvent)
                .where(EmailEvent.provider_message_id == message_id[:255])
                .values(status=STATUS[kind])
            )
        done[kind] += 1
        if stopped:
            # No address in the log: the reason is enough to watch bounce rates.
            logger.warning("email_address_suppressed", extra={"reason": kind})
    await db.commit()
    return dict(done)
