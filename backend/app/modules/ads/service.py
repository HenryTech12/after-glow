"""House and sponsor ads on the free tier (D-111).

Two placements, both slots we sell and manage ourselves in the Studio:

- **pre-roll**: a 16:9 picture card before the film starts, shown for its `seconds` (3-15) and
  skippable after `skip_after` (0-5). Only when a film starts from the beginning, at most once
  every ADS_PREROLL_EVERY_MINUTES per account (or guest device), never in a watch party, and
  never during the film: there are no mid-rolls.
- **banner**: a 3:1 picture on the title page and Home.

Nobody on Premium, and no kids profile, ever gets either; the server decides, every time.

A picture card rather than a video keeps an ad to a few tens of KB on a phone's data plan. The
choice of ad goes through `AdProvider`: today only `HouseAds` (our own table, weighted by each
ad's weight). A video ad network later is another provider behind the same interface; none is
integrated now.

Each ad served carries a signed token naming the ad, its placement and an expiry. Its events
(impression, click, skip, complete) count once per token, so a reload or a script can't
inflate a sponsor's numbers.
"""

import base64
import hashlib
import hmac
import json
import random
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal, Protocol

from redis.asyncio import Redis
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.modules.ads.models import Ad, AdStat
from app.modules.billing.subscriptions import Entitlements

Placement = Literal["preroll", "banner"]
Event = Literal["impression", "click", "skip", "complete"]
TOKEN_SECONDS = 6 * 3600
WIDTHS: dict[str, tuple[int, int]] = {"preroll": (1280, 640), "banner": (1200, 600)}
SIZES: dict[str, tuple[int, int]] = {"preroll": (1280, 720), "banner": (1200, 400)}
COLUMN = {"impression": "impressions", "click": "clicks", "skip": "skips", "complete": "completes"}


def now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class AdChoice:
    id: str
    placement: str
    sponsor: str
    headline: str
    click_url: str | None
    image_key: str
    seconds: int
    skip_after: int


class AdProvider(Protocol):
    """Where ads come from. A video ad network would be another implementation."""

    name: str

    async def pick(
        self, db: AsyncSession, placement: Placement, territory: str, at: datetime
    ) -> AdChoice | None: ...


class HouseAds:
    name = "house"

    async def pick(
        self, db: AsyncSession, placement: Placement, territory: str, at: datetime
    ) -> AdChoice | None:
        rows = list(
            await db.scalars(
                select(Ad).where(
                    Ad.placement == placement,
                    Ad.status == "active",
                    Ad.image_key.is_not(None),
                    or_(Ad.starts_at.is_(None), Ad.starts_at <= at),
                    or_(Ad.ends_at.is_(None), Ad.ends_at > at),
                )
            )
        )
        rows = [r for r in rows if not r.territories or territory in r.territories]
        if not rows:
            return None
        ad = random.choices(rows, weights=[r.weight for r in rows], k=1)[0]  # noqa: S311
        assert ad.image_key is not None
        return AdChoice(
            id=ad.id,
            placement=ad.placement,
            sponsor=ad.sponsor,
            headline=ad.headline,
            click_url=ad.click_url,
            image_key=ad.image_key,
            seconds=ad.seconds,
            skip_after=ad.skip_after,
        )


PROVIDERS: dict[str, AdProvider] = {"house": HouseAds()}


def provider(settings: Settings) -> AdProvider:
    return PROVIDERS[settings.ads_provider]


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def sign_token(settings: Settings, ad_id: str, placement: str) -> str:
    claims = {
        "a": ad_id,
        "p": placement,
        "e": int(time.time()) + TOKEN_SECONDS,
        "n": secrets.token_hex(6),
    }
    body = _b64(json.dumps(claims, separators=(",", ":")).encode())
    mac = hmac.new(f"ads:{settings.secret_key}".encode(), body.encode(), hashlib.sha256).digest()
    return f"{body}.{_b64(mac)}"


def read_token(settings: Settings, token: str) -> dict[str, object] | None:
    try:
        body, mac = token.split(".")
        expected = hmac.new(
            f"ads:{settings.secret_key}".encode(), body.encode(), hashlib.sha256
        ).digest()
        if not hmac.compare_digest(_b64(expected), mac):
            return None
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(claims, dict) or not isinstance(claims.get("e"), int):
        return None
    if claims["e"] <= time.time():
        return None
    return claims


def image_urls(settings: Settings, choice: AdChoice) -> dict[str, str]:
    base = settings.media_public_url.rstrip("/")
    big, small = WIDTHS[choice.placement]
    return {
        str(big): f"{base}/a/{choice.image_key}-{big}.webp",
        str(small): f"{base}/a/{choice.image_key}-{small}.webp",
    }


async def decide(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    ent: Entitlements,
    placement: Placement,
    territory: str,
    subject: str,
) -> AdChoice | None:
    """The ad for this viewer now, if any. `subject` is the account or guest device; for a
    pre-roll it also spaces them out (one every ADS_PREROLL_EVERY_MINUTES)."""
    if not ent.ads:
        return None
    if placement == "preroll" and settings.ads_preroll_every_minutes > 0:
        key = "ads:preroll:" + hashlib.sha256(subject.encode()).hexdigest()[:32]
        if await redis.exists(key):
            return None
        choice = await provider(settings).pick(db, placement, territory, now())
        if choice is not None:
            await redis.set(key, "1", ex=settings.ads_preroll_every_minutes * 60)
        return choice
    return await provider(settings).pick(db, placement, territory, now())


async def count(
    db: AsyncSession, redis: Redis, settings: Settings, token: str, event: Event
) -> bool:
    """Counts one event for the ad its token names; False if refused or already counted."""
    claims = read_token(settings, token)
    if claims is None or not isinstance(claims.get("a"), str):
        return False
    once = "ads:event:" + hashlib.sha256(f"{token}:{event}".encode()).hexdigest()[:40]
    if not await redis.set(once, "1", ex=TOKEN_SECONDS, nx=True):
        return False
    ad_id = str(claims["a"])
    if await db.get(Ad, ad_id) is None:
        return False
    column = COLUMN[event]
    day: date = now().date()
    values: dict[str, object] = {"impressions": 0, "clicks": 0, "skips": 0, "completes": 0}
    values[column] = 1
    stmt = insert(AdStat).values(ad_id=ad_id, day=day, **values)
    stmt = stmt.on_conflict_do_update(
        index_elements=["ad_id", "day"],
        set_={column: getattr(AdStat, column) + 1},
    )
    await db.execute(stmt)
    await db.commit()
    return True
