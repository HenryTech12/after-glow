"""Writes audit records (spec 13). Call inside the transaction of the action it records."""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.context import current_request_id
from app.modules.audit.models import AuditLog


async def record(
    db: AsyncSession,
    *,
    actor: uuid.UUID | None,
    action: str,
    target_type: str,
    target_id: str | None,
    details: dict[str, Any] | None = None,
) -> None:
    db.add(
        AuditLog(
            actor_id=actor,
            action=action,
            target_type=target_type,
            target_id=target_id,
            details=details or {},
            request_id=current_request_id(),
        )
    )
