"""House ads (D-111).

Viewers:
- GET  /ads/banner?slot=title|home           a banner for this viewer, or null (Premium, kids,
                                              nothing scheduled)
- POST /ads/events                            {token, event}: impression, click, skip, complete

Studio (editors):
- GET    /studio/ads                          every ad with its last 30 days' counts
- POST   /studio/ads                          a new ad (draft)
- PATCH  /studio/ads/{id}                     edit; activate once its picture is ready
- DELETE /studio/ads/{id}
- POST   /studio/ads/{id}/image/upload        a presigned PUT for the picture (size + SHA-256 bound)
- POST   /studio/ads/{id}/image               convert the uploaded picture in the sandbox
- GET    /studio/ads/{id}/stats               daily counts

The pre-roll itself comes with the playback start answer (playback/service.py), so a film
starts with one request, not two.
"""

import asyncio
import base64
import binascii
import re
import secrets
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Request, Response
from pydantic import BaseModel, Field, HttpUrl, field_validator, model_validator
from sqlalchemy import func, select

from app.core.api import API_PREFIX
from app.core.deps import AppSettings, DbSession, RedisClient, client_ip
from app.core.errors import AppError
from app.core.rate_limit import Limit, enforce
from app.integrations.storage import Storage
from app.modules.ads import service
from app.modules.ads.models import Ad, AdStat
from app.modules.ads.schemas import AdOut, ad_out
from app.modules.audit.service import record
from app.modules.auth.deps import CurrentViewer, SignedIn, require_roles
from app.modules.billing import subscriptions as entitlements
from app.modules.catalogue.router import ViewerScope
from app.modules.profiles.models import Profile

router = APIRouter(prefix=API_PREFIX, tags=["ads"])

Editors = Annotated[SignedIn, require_roles("editor")]
AdId = Annotated[str, Path(pattern=r"^ad_[0-9a-f]{16}$")]
EVENT_LIMIT = Limit("ad-events", 120, 600)
UPLOAD_LIMIT = Limit("ad-image", 30, 3600)
AD_TYPES = ("image/jpeg", "image/png", "image/webp")
MAX_AD_BYTES = 2 * 1024 * 1024
UPLOAD_SECONDS = 15 * 60
UPLOAD_KEY = re.compile(r"^ads/(ad_[0-9a-f]{16})/[A-Za-z0-9_-]{16,64}$")


class AdEventIn(BaseModel):
    token: str = Field(min_length=20, max_length=400)
    event: Literal["impression", "click", "skip", "complete"]


@router.get("/ads/banner", response_model=AdOut | None)
async def banner(
    request: Request,
    viewer: CurrentViewer,
    scope: ViewerScope,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
    response: Response,
    slot: Annotated[Literal["title", "home"], Query()] = "title",
) -> AdOut | None:
    response.headers["Cache-Control"] = "private, no-store"
    profile = None
    if viewer.session is not None and viewer.session.profile_id is not None:
        profile = await db.get(Profile, viewer.session.profile_id)
    ent = await entitlements.of(db, settings, viewer.user, profile)
    subject = str(viewer.user.id) if viewer.user else client_ip(request)
    choice = await service.decide(db, redis, settings, ent, "banner", scope.territory, subject)
    return ad_out(settings, choice) if choice else None


@router.post("/ads/events", status_code=204)
async def event(
    body: AdEventIn,
    request: Request,
    viewer: CurrentViewer,
    db: DbSession,
    redis: RedisClient,
    settings: AppSettings,
) -> Response:
    subject = str(viewer.user.id) if viewer.user else client_ip(request)
    await enforce(redis, EVENT_LIMIT, subject)
    await service.count(db, redis, settings, body.token, body.event)
    # The same answer whether or not it counted: nothing to learn by probing.
    return Response(status_code=204)


# --- Studio ---------------------------------------------------------------------------------


class AdIn(BaseModel):
    placement: Literal["preroll", "banner"]
    name: str = Field(min_length=2, max_length=80)
    sponsor: str = Field(min_length=2, max_length=80)
    headline: str = Field(default="", max_length=90)
    click_url: HttpUrl | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    weight: int = Field(default=1, ge=1, le=10)
    seconds: int = Field(default=6, ge=3, le=15)
    skip_after: int = Field(default=3, ge=0, le=5)
    territories: list[Annotated[str, Field(pattern=r"^[A-Z]{2}$")]] = Field(
        default_factory=list, max_length=60
    )

    @field_validator("click_url")
    @classmethod
    def _https(cls, v: HttpUrl | None) -> HttpUrl | None:
        if v is not None and v.scheme != "https":
            raise ValueError("Use an https:// link.")
        return v

    @model_validator(mode="after")
    def _fits(self) -> "AdIn":
        if self.skip_after > self.seconds:
            raise ValueError("Skipping can't start after the ad ends.")
        if self.starts_at and self.ends_at and self.ends_at <= self.starts_at:
            raise ValueError("The ad must end after it starts.")
        return self


class AdPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    sponsor: str | None = Field(default=None, min_length=2, max_length=80)
    headline: str | None = Field(default=None, max_length=90)
    click_url: HttpUrl | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    weight: int | None = Field(default=None, ge=1, le=10)
    seconds: int | None = Field(default=None, ge=3, le=15)
    skip_after: int | None = Field(default=None, ge=0, le=5)
    territories: list[Annotated[str, Field(pattern=r"^[A-Z]{2}$")]] | None = Field(
        default=None, max_length=60
    )
    status: Literal["draft", "active", "paused"] | None = None

    @field_validator("click_url")
    @classmethod
    def _https(cls, v: HttpUrl | None) -> HttpUrl | None:
        if v is not None and v.scheme != "https":
            raise ValueError("Use an https:// link.")
        return v


class AdTotals(BaseModel):
    impressions: int
    clicks: int
    skips: int
    completes: int


class StudioAd(BaseModel):
    id: str
    placement: Literal["preroll", "banner"]
    name: str
    sponsor: str
    headline: str
    click_url: str | None
    status: Literal["draft", "active", "paused"]
    starts_at: datetime | None
    ends_at: datetime | None
    weight: int
    seconds: int
    skip_after: int
    territories: list[str]
    image_status: Literal["none", "processing", "ready", "failed"]
    image_error: str
    images: dict[str, str]
    last_30_days: AdTotals


class AdDay(BaseModel):
    day: date
    impressions: int
    clicks: int
    skips: int
    completes: int


class AdImageUploadIn(BaseModel):
    content_type: Literal["image/jpeg", "image/png", "image/webp"]
    size: int = Field(gt=0)
    sha256: str = Field(min_length=44, max_length=44)


class AdImageUpload(BaseModel):
    key: str
    url: str
    headers: dict[str, str]


class AdImageIn(BaseModel):
    key: str = Field(max_length=200)


ImageEnqueue = Callable[[str, str], None]


def celery_image_enqueue(ad_id: str, request_id: str) -> None:
    from app.workers.tasks.ads import make_ad_image

    make_ad_image.apply_async(kwargs={"ad_id": ad_id, "request": request_id}, queue="media_check")


async def _totals(db: DbSession, ad_ids: list[str]) -> dict[str, AdTotals]:
    since = datetime.now(UTC).date() - timedelta(days=30)
    rows = await db.execute(
        select(
            AdStat.ad_id,
            func.sum(AdStat.impressions),
            func.sum(AdStat.clicks),
            func.sum(AdStat.skips),
            func.sum(AdStat.completes),
        )
        .where(AdStat.ad_id.in_(ad_ids), AdStat.day >= since)
        .group_by(AdStat.ad_id)
    )
    return {
        r[0]: AdTotals(
            impressions=int(r[1]), clicks=int(r[2]), skips=int(r[3]), completes=int(r[4])
        )
        for r in rows
    }


def studio_ad(settings: AppSettings, ad: Ad, totals: AdTotals | None) -> StudioAd:
    images: dict[str, str] = {}
    if ad.image_key:
        images = service.image_urls(
            settings,
            service.AdChoice(
                ad.id, ad.placement, ad.sponsor, ad.headline, ad.click_url, ad.image_key, 0, 0
            ),
        )
    return StudioAd(
        id=ad.id,
        placement=ad.placement,
        name=ad.name,
        sponsor=ad.sponsor,
        headline=ad.headline,
        click_url=ad.click_url,
        status=ad.status,
        starts_at=ad.starts_at,
        ends_at=ad.ends_at,
        weight=ad.weight,
        seconds=ad.seconds,
        skip_after=ad.skip_after,
        territories=list(ad.territories),
        image_status=ad.image_status,
        image_error=ad.image_error,
        images=images,
        last_30_days=totals or AdTotals(impressions=0, clicks=0, skips=0, completes=0),
    )


async def _ad(db: DbSession, ad_id: str, lock: bool = False) -> Ad:
    ad = await db.get(Ad, ad_id, with_for_update=lock)
    if ad is None:
        raise AppError("AD_NOT_FOUND", "That ad was not found.", 404)
    return ad


@router.get("/studio/ads", response_model=list[StudioAd])
async def studio_list(editor: Editors, db: DbSession, settings: AppSettings) -> list[StudioAd]:
    ads = list(await db.scalars(select(Ad).order_by(Ad.created_at.desc()).limit(200)))
    totals = await _totals(db, [a.id for a in ads]) if ads else {}
    return [studio_ad(settings, a, totals.get(a.id)) for a in ads]


@router.post("/studio/ads", response_model=StudioAd, status_code=201)
async def studio_create(
    body: AdIn, editor: Editors, db: DbSession, settings: AppSettings
) -> StudioAd:
    ad = Ad(
        id=f"ad_{secrets.token_hex(8)}",
        placement=body.placement,
        name=body.name,
        sponsor=body.sponsor,
        headline=body.headline,
        click_url=str(body.click_url) if body.click_url else None,
        status="draft",
        starts_at=body.starts_at,
        ends_at=body.ends_at,
        weight=body.weight,
        seconds=body.seconds,
        skip_after=body.skip_after,
        territories=body.territories,
        image_status="none",
        image_error="",
        created_by=editor.user.id,
    )
    db.add(ad)
    await record(
        db,
        actor=editor.user.id,
        action="ad.created",
        target_type="ad",
        target_id=ad.id,
        details={"placement": ad.placement, "sponsor": ad.sponsor},
    )
    await db.commit()
    return studio_ad(settings, ad, None)


@router.patch("/studio/ads/{ad_id}", response_model=StudioAd)
async def studio_patch(
    ad_id: AdId, body: AdPatch, editor: Editors, db: DbSession, settings: AppSettings
) -> StudioAd:
    ad = await _ad(db, ad_id, lock=True)
    changes = body.model_dump(exclude_unset=True, mode="json")
    for name, value in changes.items():
        if name in ("starts_at", "ends_at"):
            setattr(ad, name, getattr(body, name))
        elif name != "status":
            setattr(ad, name, value)
    if ad.skip_after > ad.seconds:
        raise AppError("VALIDATION_ERROR", "Skipping can't start after the ad ends.", 422)
    if ad.starts_at and ad.ends_at and ad.ends_at <= ad.starts_at:
        raise AppError("VALIDATION_ERROR", "The ad must end after it starts.", 422)
    if body.status is not None:
        if body.status == "active" and (ad.image_key is None or ad.image_status == "processing"):
            raise AppError("AD_IMAGE_REQUIRED", "Add the ad's picture before switching it on.", 409)
        ad.status = body.status
    ad.updated_at = datetime.now(UTC)
    await record(
        db,
        actor=editor.user.id,
        action="ad.updated",
        target_type="ad",
        target_id=ad.id,
        details=changes,
    )
    await db.commit()
    totals = await _totals(db, [ad.id])
    return studio_ad(settings, ad, totals.get(ad.id))


@router.delete("/studio/ads/{ad_id}", status_code=204)
async def studio_delete(ad_id: AdId, editor: Editors, db: DbSession, request: Request) -> Response:
    ad = await _ad(db, ad_id, lock=True)
    old = ad.image_key
    await db.delete(ad)
    await record(db, actor=editor.user.id, action="ad.deleted", target_type="ad", target_id=ad_id)
    await db.commit()
    if old:
        storage: Storage = request.app.state.storage
        await asyncio.to_thread(storage.delete_media_prefix, f"{old}-")
    return Response(status_code=204)


@router.post("/studio/ads/{ad_id}/image/upload", response_model=AdImageUpload)
async def studio_image_upload(
    ad_id: AdId,
    body: AdImageUploadIn,
    editor: Editors,
    db: DbSession,
    redis: RedisClient,
    request: Request,
) -> AdImageUpload:
    await _ad(db, ad_id)
    if body.size > MAX_AD_BYTES:
        raise AppError("AD_IMAGE_TOO_LARGE", "Use a picture of 2 MB or less.", 422)
    try:
        if len(base64.b64decode(body.sha256, validate=True)) != 32:
            raise ValueError
    except (binascii.Error, ValueError) as err:
        raise AppError("VALIDATION_ERROR", "The file's checksum is not valid.", 422) from err
    await enforce(redis, UPLOAD_LIMIT, str(editor.user.id))
    key = f"ads/{ad_id}/{secrets.token_urlsafe(18)}"
    storage: Storage = request.app.state.storage
    url = storage.put_url(key, body.content_type, body.size, body.sha256, UPLOAD_SECONDS)
    return AdImageUpload(
        key=key,
        url=url,
        headers={"Content-Type": body.content_type, "x-amz-checksum-sha256": body.sha256},
    )


@router.post("/studio/ads/{ad_id}/image", response_model=StudioAd, status_code=202)
async def studio_image(
    ad_id: AdId,
    body: AdImageIn,
    editor: Editors,
    db: DbSession,
    settings: AppSettings,
    request: Request,
) -> StudioAd:
    match = UPLOAD_KEY.match(body.key)
    if not match or match.group(1) != ad_id:
        raise AppError("VALIDATION_ERROR", "Upload the picture first.", 422)
    storage: Storage = request.app.state.storage
    stored = await asyncio.to_thread(storage.head, body.key)
    if stored is None:
        raise AppError("AD_IMAGE_NOT_UPLOADED", "The picture did not arrive. Try again.", 422)
    if stored.size > MAX_AD_BYTES or stored.content_type not in AD_TYPES:
        raise AppError("AD_IMAGE_TOO_LARGE", "Use a JPEG, PNG or WebP of 2 MB or less.", 422)
    ad = await _ad(db, ad_id, lock=True)
    request_id = secrets.token_hex(8)
    ad.image_request, ad.image_pending = request_id, body.key
    ad.image_status, ad.image_error = "processing", ""
    await record(
        db, actor=editor.user.id, action="ad.image_requested", target_type="ad", target_id=ad_id
    )
    await db.commit()
    enqueue: ImageEnqueue = request.app.state.ad_image_enqueue
    await asyncio.to_thread(enqueue, ad_id, request_id)
    return studio_ad(settings, ad, None)


@router.get("/studio/ads/{ad_id}/stats", response_model=list[AdDay])
async def studio_stats(
    ad_id: AdId,
    editor: Editors,
    db: DbSession,
    days: Annotated[int, Query(ge=1, le=365)] = 30,
) -> list[AdDay]:
    await _ad(db, ad_id)
    since = datetime.now(UTC).date() - timedelta(days=days)
    rows = await db.scalars(
        select(AdStat).where(AdStat.ad_id == ad_id, AdStat.day >= since).order_by(AdStat.day)
    )
    return [
        AdDay(
            day=r.day,
            impressions=r.impressions,
            clicks=r.clicks,
            skips=r.skips,
            completes=r.completes,
        )
        for r in rows
    ]
