"""POST /api/v1/glow (spec 8.11; D-087). Guests and accounts alike, in the viewer's own scope."""

from fastapi import APIRouter, Request, Response

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.core.rate_limit import Limit, enforce
from app.integrations.llm import LLM
from app.modules.auth.deps import CurrentViewer
from app.modules.catalogue.router import ViewerScope
from app.modules.glow import service
from app.modules.glow.schemas import GlowIn, GlowOut
from app.modules.profiles.models import Profile

router = APIRouter(prefix=API_PREFIX, tags=["glow"])


@router.post("/glow", response_model=GlowOut)
async def glow(
    body: GlowIn,
    request: Request,
    response: Response,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> GlowOut:
    subject = f"user:{viewer.user.id}" if viewer.user else f"ip:{client_ip(request)}"
    await enforce(
        redis,
        Limit("glow", settings.glow_per_minute, 60),
        subject,
        "Glow needs a short breather. Try again in a minute.",
    )
    can_party = False
    if viewer.user is not None and viewer.session is not None and viewer.session.profile_id:
        profile = await db.get(Profile, viewer.session.profile_id)
        can_party = profile is not None and profile.user_id == viewer.user.id and not profile.kids
    llm: LLM | None = getattr(request.app.state, "llm", None)
    response.headers["cache-control"] = "private, no-store"
    return await service.ask(db, redis, settings, llm, body, scope, can_party)
