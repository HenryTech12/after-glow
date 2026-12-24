"""The account emails this module sends. They always use the security queue (D-063)."""

import uuid
from datetime import datetime

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.email.service import Enqueue, queue_email
from app.modules.users.models import User


async def send_to(
    request: Request,
    db: AsyncSession,
    settings: Settings,
    *,
    user_id: uuid.UUID | None,
    to: str,
    name: str,
    template: str,
    path: str,
    expires_at: datetime | None,
    extra: dict[str, str] | None = None,
) -> None:
    enqueue: Enqueue = request.app.state.email_enqueue
    await queue_email(
        db,
        user_id=user_id,
        to=to,
        name=name,
        template=template,
        priority="security",
        context={
            "name": name,
            "link": f"{settings.public_web_url.rstrip('/')}{path}",
            **(extra or {}),
        },
        expires_at=expires_at,
        enqueue=enqueue,
    )


async def send(
    request: Request,
    db: AsyncSession,
    settings: Settings,
    user: User,
    template: str,
    path: str,
    expires_at: datetime | None,
    extra: dict[str, str] | None = None,
) -> None:
    await send_to(
        request,
        db,
        settings,
        user_id=user.id,
        to=user.email,
        name=user.display_name,
        template=template,
        path=path,
        expires_at=expires_at,
        extra=extra,
    )
