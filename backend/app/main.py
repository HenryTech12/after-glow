"""Application factory."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from starlette.responses import Response

from app.core.api import API_PREFIX
from app.core.config import Settings, get_settings
from app.core.db import Database
from app.core.errors import register_error_handlers
from app.core.logging import configure_logging, init_sentry
from app.core.middleware import RequestContextMiddleware
from app.core.redis import create_redis
from app.integrations.llm import llm_from_settings
from app.integrations.payments import payments_from_settings
from app.integrations.rtc import provider_from_settings as rtc_provider
from app.integrations.storage import Storage
from app.modules.admin.router import router as studio_router
from app.modules.ads.router import celery_image_enqueue as celery_ad_image_enqueue
from app.modules.ads.router import router as ads_router
from app.modules.auth.google import router as google_router
from app.modules.auth.mfa import router as mfa_router
from app.modules.auth.router import router as auth_router
from app.modules.billing.router import router as billing_router
from app.modules.catalogue.router import router as catalogue_router
from app.modules.catalogue.stills import celery_enqueue as celery_still_enqueue
from app.modules.catalogue.stills import router as stills_router
from app.modules.catalogue.studio import router as studio_catalogue_router
from app.modules.circles.moderation import router as moderation_router
from app.modules.circles.router import router as circles_router
from app.modules.community.router import router as community_router
from app.modules.email.router import router as email_router
from app.modules.email.service import celery_enqueue
from app.modules.food.router import router as food_router
from app.modules.glow.router import router as glow_router
from app.modules.health.router import router as health_router
from app.modules.library.router import router as library_router
from app.modules.notifications.router import push_router
from app.modules.notifications.router import router as notifications_router
from app.modules.onboarding.router import router as onboarding_router
from app.modules.parties import call as party_call
from app.modules.parties.router import router as parties_router
from app.modules.payouts.router import router as payouts_router
from app.modules.payouts.runs import celery_transfer_queue
from app.modules.playback.router import router as playback_router
from app.modules.premieres.router import router as premieres_router
from app.modules.producer.router import router as producer_router
from app.modules.profiles.router import router as profiles_router
from app.modules.protection.router import celery_monitor_enqueue
from app.modules.protection.router import router as protection_router
from app.modules.requests.router import router as requests_router
from app.modules.subtitles.router import router as subtitles_router
from app.modules.uploads.router import router as uploads_router
from app.modules.users.router import router as account_router
from app.modules.video_processing.queue import celery_enqueue as celery_media_enqueue
from app.realtime.gateway import Hub
from app.realtime.gateway import router as realtime_router


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    init_sentry(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.settings = settings
        app.state.db = Database(settings)
        app.state.redis = create_redis(settings)
        # Outbound HTTP (Google sign-in): timeouts on every call; tests swap the transport.
        app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=5.0))
        party_call.configure(rtc_provider(settings, app.state.http))
        app.state.llm = llm_from_settings(settings, app.state.http)
        # Paystack (D-107), or None when payments are off; tests swap in the stand-in.
        app.state.payments = payments_from_settings(settings, app.state.http)
        # Hands queued email to Celery; tests swap it for a list.
        app.state.email_enqueue = celery_enqueue
        # Hands approved payout transfers to Celery (D-117); tests swap it for a list.
        app.state.payout_queue = celery_transfer_queue
        # Object storage (D-070), and the hand-off of completed uploads to the media check.
        app.state.storage = Storage(settings)
        app.state.media_enqueue = celery_media_enqueue
        # Episode stills (D-104) go to the same sandbox workers.
        app.state.still_enqueue = celery_still_enqueue
        # Ad pictures (D-111) go there too.
        app.state.ad_image_enqueue = celery_ad_image_enqueue
        # The YouTube search, run now from the Studio (D-126).
        app.state.monitor_enqueue = celery_monitor_enqueue
        # Realtime fan-out for this process's WebSockets (D-077).
        app.state.hub = Hub(app.state.redis, settings)
        app.state.hub.db_sessionmaker = app.state.db.sessionmaker
        await app.state.hub.start()
        try:
            yield
        finally:
            await app.state.hub.stop()
            await app.state.http.aclose()
            await app.state.redis.aclose()
            await app.state.db.dispose()

    app = FastAPI(
        title=f"{settings.brand_name} API",
        version="0.1.0",
        openapi_url=f"{API_PREFIX}/openapi.json",
        docs_url=None if settings.is_production else f"{API_PREFIX}/docs",
        swagger_ui_oauth2_redirect_url=f"{API_PREFIX}/docs/oauth2-redirect",
        redoc_url=None,
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["content-type", "x-request-id", "idempotency-key", "x-csrf-token"],
        expose_headers=["x-request-id", "x-csrf-token", "retry-after", "content-disposition"],
        max_age=600,
    )
    # HSTS wherever the API is served over HTTPS for real: staging and production (D-094).
    app.add_middleware(RequestContextMiddleware, hsts=settings.cookie_secure)
    register_error_handlers(app)

    app.include_router(health_router)
    app.include_router(auth_router)
    app.include_router(google_router)
    app.include_router(catalogue_router)
    app.include_router(mfa_router)
    app.include_router(profiles_router)
    app.include_router(library_router)
    app.include_router(account_router)
    app.include_router(studio_router)
    app.include_router(studio_catalogue_router)
    app.include_router(stills_router)
    app.include_router(uploads_router)
    app.include_router(subtitles_router)
    app.include_router(playback_router)
    app.include_router(circles_router)
    app.include_router(moderation_router)
    app.include_router(realtime_router)
    app.include_router(parties_router)
    app.include_router(notifications_router)
    app.include_router(push_router)
    app.include_router(glow_router)
    app.include_router(producer_router)
    app.include_router(requests_router)
    app.include_router(onboarding_router)
    app.include_router(billing_router)
    app.include_router(premieres_router)
    app.include_router(ads_router)
    app.include_router(payouts_router)
    app.include_router(protection_router)
    app.include_router(food_router)
    app.include_router(community_router)
    app.include_router(email_router)

    @app.get("/metrics", include_in_schema=False)
    async def metrics() -> Response:
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return app


app = create_app()
