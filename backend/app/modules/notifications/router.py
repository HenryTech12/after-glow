"""Notifications (spec 8.14): the bell panel and the notification centre.

- GET  /notifications            the latest 50, newest first
- GET  /notifications/unread     the unread count, for the bell (cheap; polled)
- POST /notifications/read       mark some ({"ids": [...]}) or all ({}) as read

Web push (D-145):
- GET    /push/config            whether push is on, and the VAPID public key
- GET    /push/subscriptions     this account's subscribed browsers
- POST   /push/subscriptions     subscribe this browser (after the person turned push on)
- DELETE /push/subscriptions     unsubscribe a browser ({"endpoint": ...})
"""

import uuid
from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Header, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import AppSettings, DbSession, RedisClient
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.integrations.push import unb64url
from app.modules.auth import sessions
from app.modules.auth.deps import Account
from app.modules.notifications import service
from app.modules.notifications.models import PushSubscription

router = APIRouter(prefix=f"{API_PREFIX}/notifications", tags=["notifications"])


class NotificationOut(BaseModel):
    id: str
    kind: Literal[
        "party_invite",
        "party_request",
        "party_reminder",
        "party_live",
        "party_cancelled",
        "new_episode",
        "mention",
        "reply",
        "request_arrived",
        "producer_approved",
        "producer_declined",
        "group_posts",
    ]
    title: str
    body: str
    href: str
    created_at: str
    read: bool
    party_id: str | None
    actionable: bool
    # How many events this notice stands for (grouped notices: "5 new posts in ...").
    count: int


class NotificationList(BaseModel):
    items: list[NotificationOut]
    unread: int


class ReadIn(BaseModel):
    ids: list[str] | None = Field(default=None, max_length=100)


@router.get("", response_model=NotificationList)
async def notifications(account: Account, db: DbSession, response: Response) -> NotificationList:
    response.headers["Cache-Control"] = "private, no-store"
    rows = await service.recent(db, account.user.id)
    items = [
        NotificationOut(
            id=r.id,
            kind=r.kind,
            title=r.title,
            body=r.body,
            href=r.href,
            created_at=r.created_at.isoformat().replace("+00:00", "Z"),
            read=r.read,
            party_id=r.party_id,
            actionable=r.actionable,
            count=r.count,
        )
        for r in rows
    ]
    # Every unread notice, not only those in the latest 50.
    return NotificationList(items=items, unread=await service.unread_count(db, account.user.id))


class UnreadOut(BaseModel):
    unread: int


@router.get("/unread", response_model=UnreadOut)
async def unread(account: Account, db: DbSession, response: Response) -> UnreadOut:
    response.headers["Cache-Control"] = "private, no-store"
    return UnreadOut(unread=await service.unread_count(db, account.user.id))


@router.post("/read", status_code=204)
async def mark_read(body: ReadIn, account: Account, db: DbSession) -> Response:
    ids: list[uuid.UUID] | None = None
    if body.ids is not None:
        try:
            ids = [uuid.UUID(i) for i in body.ids]
        except ValueError:
            raise AppError("VALIDATION_ERROR", "Unknown notification.", 422) from None
    await service.mark_read(db, account.user.id, ids)
    return Response(status_code=204)


push_router = APIRouter(prefix=f"{API_PREFIX}/push", tags=["notifications"])
MAX_SUBSCRIPTIONS = 10
PUSH_SUBSCRIBE = Limit("push_subscribe", 20, 60 * 60)


class PushConfig(BaseModel):
    enabled: bool
    public_key: str | None


@push_router.get("/config", response_model=PushConfig)
async def push_config(settings: AppSettings) -> PushConfig:
    on = bool(settings.vapid_public_key and settings.vapid_private_key)
    return PushConfig(enabled=on, public_key=settings.vapid_public_key if on else None)


class PushKeys(BaseModel):
    p256dh: str = Field(min_length=80, max_length=100, pattern=r"^[A-Za-z0-9_-]+=*$")
    auth: str = Field(min_length=16, max_length=32, pattern=r"^[A-Za-z0-9_-]+=*$")


class PushSubscribeIn(BaseModel):
    endpoint: str = Field(min_length=20, max_length=1000)
    keys: PushKeys
    data_saver_ok: bool = False


class PushEndpointIn(BaseModel):
    endpoint: str = Field(min_length=20, max_length=1000)


class PushSubscriptionOut(BaseModel):
    id: str
    label: str
    data_saver_ok: bool
    created_at: str
    last_sent_at: str | None
    this_browser: bool


class PushSubscriptions(BaseModel):
    items: list[PushSubscriptionOut]


def _allowed_endpoint(settings: Settings, endpoint: str) -> bool:
    """Only HTTPS URLs on the browsers' own push services (D-145): the server posts to this
    URL, so anything else would let a caller aim our requests at any host (SSRF)."""
    parts = urlsplit(endpoint)
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.port not in (None, 443) or parts.username:
        return False
    return any(host == h or host.endswith(f".{h}") for h in settings.push_service_hosts)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat().replace("+00:00", "Z") if value else None


async def _list(db: DbSession, user_id: uuid.UUID, current: str | None) -> PushSubscriptions:
    rows = await db.scalars(
        select(PushSubscription)
        .where(PushSubscription.user_id == user_id)
        .order_by(PushSubscription.created_at.desc())
    )
    return PushSubscriptions(
        items=[
            PushSubscriptionOut(
                id=str(r.id),
                label=r.label,
                data_saver_ok=r.data_saver_ok,
                created_at=_iso(r.created_at) or "",
                last_sent_at=_iso(r.last_sent_at),
                this_browser=r.endpoint == current,
            )
            for r in rows
        ]
    )


@push_router.get("/subscriptions", response_model=PushSubscriptions)
async def push_subscriptions(
    account: Account,
    db: DbSession,
    response: Response,
    endpoint: Annotated[str | None, Query(max_length=1000)] = None,
) -> PushSubscriptions:
    response.headers["Cache-Control"] = "private, no-store"
    return await _list(db, account.user.id, endpoint)


@push_router.post("/subscriptions", response_model=PushSubscriptions)
async def subscribe(
    body: PushSubscribeIn,
    account: Account,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    user_agent: Annotated[str | None, Header(max_length=500)] = None,
) -> PushSubscriptions:
    if not (settings.vapid_public_key and settings.vapid_private_key):
        raise AppError("PUSH_UNAVAILABLE", "Push notifications aren't switched on yet.", 409)
    await enforce(redis, PUSH_SUBSCRIBE, str(account.user.id), "Try again in a few minutes.")
    if not _allowed_endpoint(settings, body.endpoint):
        raise AppError("PUSH_ENDPOINT_INVALID", "This browser's push service isn't supported.", 422)
    try:
        if len(unb64url(body.keys.p256dh)) != 65 or len(unb64url(body.keys.auth)) != 16:
            raise ValueError
    except ValueError:
        raise AppError("VALIDATION_ERROR", "The subscription keys are not valid.", 422) from None
    held = await db.scalar(
        select(func.count()).where(
            PushSubscription.user_id == account.user.id,
            PushSubscription.endpoint != body.endpoint,
        )
    )
    if (held or 0) >= MAX_SUBSCRIPTIONS:
        # The oldest browser makes room: people rarely remove the ones they stopped using.
        oldest = await db.scalar(
            select(PushSubscription.id)
            .where(PushSubscription.user_id == account.user.id)
            .order_by(
                PushSubscription.last_sent_at.asc().nulls_first(), PushSubscription.created_at
            )
            .limit(1)
        )
        await db.execute(delete(PushSubscription).where(PushSubscription.id == oldest))
    values = {
        "user_id": account.user.id,
        "profile_id": account.session.profile_id,
        "p256dh_key": body.keys.p256dh,
        "auth_secret": body.keys.auth,
        "label": sessions.device_label(user_agent or "")[:64],
        "data_saver_ok": body.data_saver_ok,
        "failures": 0,
    }
    # An endpoint is one browser's: subscribing it again (or from another account after a
    # sign-out) moves it to the caller.
    stmt = insert(PushSubscription).values(endpoint=body.endpoint, **values)
    await db.execute(stmt.on_conflict_do_update(index_elements=["endpoint"], set_=values))
    await db.commit()
    return await _list(db, account.user.id, body.endpoint)


@push_router.delete("/subscriptions", response_model=PushSubscriptions)
async def unsubscribe(body: PushEndpointIn, account: Account, db: DbSession) -> PushSubscriptions:
    await db.execute(
        delete(PushSubscription).where(
            PushSubscription.user_id == account.user.id,
            PushSubscription.endpoint == body.endpoint,
        )
    )
    await db.commit()
    return await _list(db, account.user.id, None)


@push_router.delete("/subscriptions/{subscription_id}", response_model=PushSubscriptions)
async def remove_subscription(
    subscription_id: uuid.UUID, account: Account, db: DbSession
) -> PushSubscriptions:
    await db.execute(
        delete(PushSubscription).where(
            PushSubscription.user_id == account.user.id, PushSubscription.id == subscription_id
        )
    )
    await db.commit()
    return await _list(db, account.user.id, None)
