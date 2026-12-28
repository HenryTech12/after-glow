"""GET /api/v1/studio/dashboard (D-090): the producer dashboard. Creators see their own titles;
editors, moderators and admins see every title."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Query

from app.core.api import API_PREFIX
from app.core.deps import DbSession
from app.core.errors import AppError
from app.modules.auth.deps import SignedIn, require_roles
from app.modules.catalogue.studio import actor_of
from app.modules.producer import service
from app.modules.producer.schemas import ProducerDashboard

router = APIRouter(prefix=f"{API_PREFIX}/studio", tags=["studio"])

Producers = Annotated[SignedIn, require_roles("creator", "editor", "moderator")]


@router.get("/dashboard", response_model=ProducerDashboard)
async def dashboard(
    account: Producers,
    db: DbSession,
    days: Annotated[int, Query()] = 28,
) -> ProducerDashboard:
    if days not in service.PERIODS:
        raise AppError("VALIDATION_ERROR", "Choose 7, 28 or 90 days.", 422)
    actor = await actor_of(db, account)
    period = service.Period.of(days, await service.timezone_of(db, actor.id), datetime.now(UTC))
    if await service.has_demo(db, actor.id):
        return await service.demo_dashboard(db, actor.id, period)
    return await service.live_dashboard(db, None if actor.staff else actor.id, period)
