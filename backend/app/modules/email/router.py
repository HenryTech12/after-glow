"""Email (D-142, D-143): Brevo's webhook, unsubscribe links, the preference centre, a person's
email status and the Studio's view of the daily cap.

- POST /email/webhooks/brevo           bounces, complaints, blocks (bearer token, no session)
- POST /email/unsubscribe?token=        one-click unsubscribe (RFC 8058): mail apps POST here
- GET  /email/preferences?token=        the preference centre, from an email's footer
- PUT  /email/preferences?token=        change which categories are emailed
- GET  /me/email-status                 is email reaching me, and if not, why
- POST /me/email-status/resume          turn email back on after a complaint or soft bounces
- GET  /studio/email                    today's sends against the cap, held and digest queues
"""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Header, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.modules.auth.deps import Account, SignedIn, require_roles
from app.modules.email import links, quota, suppression, webhooks
from app.modules.email.models import EmailDigestItem, EmailEvent
from app.modules.users import settings as user_settings
from app.modules.users.models import User

router = APIRouter(prefix=API_PREFIX, tags=["email"])

# Any length up to 200: a short or garbled link answers TOKEN_INVALID (with the way out), not a
# validation error.
Token = Annotated[str, Query(min_length=1, max_length=200)]
NO_STORE = {"Cache-Control": "private, no-store"}


class WebhookOut(BaseModel):
    status: Literal["ok"]
    counts: dict[str, int]


@router.post("/email/webhooks/brevo", response_model=WebhookOut)
async def brevo_webhook(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    authorization: Annotated[str | None, Header(max_length=300)] = None,
) -> WebhookOut:
    """No session and no CSRF: Brevo calls it, with the bearer token set on the webhook."""
    if not webhooks.authorised(settings, authorization):
        raise AppError("WEBHOOK_UNAUTHORISED", "Unknown caller.", 401)
    body = await request.body()
    if len(body) > webhooks.MAX_BYTES:
        raise AppError("WEBHOOK_BODY_INVALID", "The body is too large.", 413)
    return WebhookOut(status="ok", counts=await webhooks.handle(db, settings, body))


class UnsubscribeOut(BaseModel):
    scope: str
    unsubscribed: list[str]


def _turned_off(scope: str) -> list[str]:
    if scope in ("all", "digest"):
        return list(user_settings.EMAIL_CATEGORIES)
    return [scope]


@router.post("/email/unsubscribe", response_model=UnsubscribeOut)
async def unsubscribe(token: Token, db: DbSession, settings: AppSettings) -> UnsubscribeOut:
    """One click, no sign-in and no CSRF: the signed token is the whole authority, and it can
    only turn email off. Mail apps send `List-Unsubscribe=One-Click` as the body; any body is
    accepted and ignored."""
    user_id, scope = links.parse(settings, token)
    if await db.get(User, user_id) is None:
        raise links.INVALID
    off = _turned_off(scope)
    await user_settings.set_email(db, user_id, dict.fromkeys(off, False))
    await db.commit()
    return UnsubscribeOut(scope=scope, unsubscribed=off)


class EmailPrefs(BaseModel):
    scope: str
    address: str
    email: dict[str, bool]


class EmailPrefsIn(BaseModel):
    email: dict[str, bool] = Field(max_length=20)


def _masked(address: str) -> str:
    """a•••@example.com: enough to recognise the address, not to read it off a shared screen."""
    local, _, domain = address.partition("@")
    return f"{local[:1]}•••@{domain}"


async def _prefs(db: DbSession, user: User, scope: str) -> EmailPrefs:
    loaded = await user_settings.load(db, user.id)
    return EmailPrefs(
        scope=scope,
        address=_masked(user.email),
        email={c: loaded.notifications[c]["email"] for c in user_settings.EMAIL_CATEGORIES},
    )


async def _token_user(db: DbSession, settings: AppSettings, token: str) -> tuple[User, str]:
    user_id, scope = links.parse(settings, token)
    user = await db.get(User, user_id)
    if user is None or user.delete_after is not None:
        raise links.INVALID
    return user, scope


@router.get("/email/preferences", response_model=EmailPrefs)
async def preferences(
    token: Token, db: DbSession, settings: AppSettings, response: Response
) -> EmailPrefs:
    response.headers.update(NO_STORE)
    user, scope = await _token_user(db, settings, token)
    return await _prefs(db, user, scope)


@router.put("/email/preferences", response_model=EmailPrefs)
async def save_preferences(
    token: Token, body: EmailPrefsIn, db: DbSession, settings: AppSettings, response: Response
) -> EmailPrefs:
    response.headers.update(NO_STORE)
    user, scope = await _token_user(db, settings, token)
    unknown = set(body.email) - set(user_settings.EMAIL_CATEGORIES)
    if unknown:
        raise AppError("VALIDATION_ERROR", "Unknown email category.", 422)
    await user_settings.set_email(db, user.id, body.email)
    await db.commit()
    return await _prefs(db, user, scope)


class EmailStatus(BaseModel):
    address: str
    # delivering | suppressed
    state: Literal["delivering", "suppressed"]
    reason: str | None
    can_resume: bool


async def _status(db: DbSession, settings: AppSettings, user: User) -> EmailStatus:
    reason = await suppression.reason_for(db, settings, user.email)
    return EmailStatus(
        address=_masked(user.email),
        state="delivering" if reason is None else "suppressed",
        reason=reason,
        can_resume=reason in suppression.RESUMABLE,
    )


@router.get("/me/email-status", response_model=EmailStatus)
async def email_status(
    account: Account, db: DbSession, settings: AppSettings, response: Response
) -> EmailStatus:
    response.headers.update(NO_STORE)
    return await _status(db, settings, account.user)


@router.post("/me/email-status/resume", response_model=EmailStatus)
async def resume_email(account: Account, db: DbSession, settings: AppSettings) -> EmailStatus:
    if not await suppression.resume(db, settings, account.user.email):
        raise AppError(
            "EMAIL_ADDRESS_UNDELIVERABLE",
            "Email to this address bounced. Change your email address to get email again.",
            409,
        )
    await db.commit()
    return await _status(db, settings, account.user)


class QueueStatus(BaseModel):
    day: str
    sent: int
    cap: int
    percent: int
    level: Literal["ok", "near", "party_only", "security_only"]
    warn_percent: int
    bulk_left: int
    party_left: int
    resets_at: str
    held: int
    digest_people: int
    digest_items: int
    suppressed_today: int


@router.get("/studio/email", response_model=QueueStatus)
async def queue_status(
    _: Annotated[SignedIn, require_roles("admin")],
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
) -> QueueStatus:
    response.headers.update(NO_STORE)
    now = datetime.now(UTC)
    raw = await redis.get(quota.day_key(now))
    s = quota.status_of(int(raw) if raw else 0, settings, now)
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    held = await db.scalar(select(func.count()).where(EmailEvent.status == "held"))
    people, items = (
        await db.execute(
            select(
                func.count(func.distinct(EmailDigestItem.user_id)), func.count(EmailDigestItem.id)
            ).where(EmailDigestItem.sent_at.is_(None))
        )
    ).one()
    suppressed = await db.scalar(
        select(func.count()).where(
            EmailEvent.status == "suppressed", EmailEvent.created_at >= day_start
        )
    )
    return QueueStatus(
        day=s.day,
        sent=s.sent,
        cap=s.cap,
        percent=s.percent,
        level=s.level,
        warn_percent=settings.email_cap_warn_percent,
        bulk_left=s.bulk_left,
        party_left=s.party_left,
        resets_at=s.resets_at.isoformat().replace("+00:00", "Z"),
        held=int(held or 0),
        digest_people=int(people or 0),
        digest_items=int(items or 0),
        suppressed_today=int(suppressed or 0),
    )
