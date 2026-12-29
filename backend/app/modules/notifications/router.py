"""Notifications (spec 8.14): the bell panel and the notification centre.

- GET  /notifications            the latest 50, newest first
- POST /notifications/read       mark some ({"ids": [...]}) or all ({}) as read
"""

import uuid
from typing import Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from app.core.api import API_PREFIX
from app.core.deps import DbSession
from app.core.errors import AppError
from app.modules.auth.deps import Account
from app.modules.notifications import service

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
    ]
    title: str
    body: str
    href: str
    created_at: str
    read: bool
    party_id: str | None
    actionable: bool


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
        )
        for r in rows
    ]
    return NotificationList(items=items, unread=sum(1 for i in items if not i.read))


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
