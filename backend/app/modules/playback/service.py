"""Who may play what, and what their player is told (spec 8.7, rule 8; D-075).

Starting playback checks, in order, on the server:

1. the title is available to this viewer by the catalogue's own rule (D-067: published, a
   complete licence inside its window, the viewer's territory, the profile's age limit);
2. the licence does not require DRM (no DRM on the web yet; the native app will bring it);
3. the account may watch: a profile chosen, not scheduled for deletion, email verified. A
   guest only where the licence allows guest playback;
4. the title has a published cut (the H.264 ladder up to 720p, D-072); for a series, the
   episode asked for is out and has its own (D-079);
5. the account plays fewer than PLAYBACK_STREAM_LIMIT streams.

The answer lists the master playlists, subtitles and thumbnails as media-edge URLs carrying a
token for this title's cut only. Every heartbeat checks 1-3 and 5 again and hands out the next
token, so a token never runs out while the film plays and a revoked right stops within one
token's life (PLAYBACK_TOKEN_SECONDS).
"""

import hashlib
import hmac
import ipaddress
import math
import re
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import AppError
from app.integrations.cdn import Grant, grant
from app.modules.ads import service as ads
from app.modules.ads.schemas import ad_out
from app.modules.auth.deps import Viewer
from app.modules.billing import subscriptions as entitlements
from app.modules.catalogue import service as catalogue
from app.modules.catalogue.availability import episode_is_out, episode_out
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Episode, Licence, Season, Title
from app.modules.circles import live
from app.modules.library.models import WatchProgress
from app.modules.library.schemas import EpisodeRef
from app.modules.playback import streams
from app.modules.playback.models import PlaybackSession
from app.modules.playback.schemas import (
    HeartbeatOut,
    LanguageOption,
    MarkersOut,
    PlaybackRendition,
    PlaybackSessionOut,
    PreferencesOut,
    QoeBatch,
    SourceOut,
    SpriteOut,
    SubtitleOut,
)
from app.modules.premieres import service as premieres
from app.modules.profiles.models import Profile
from app.modules.protection import watermark
from app.modules.subtitles.models import SubtitleTrack
from app.modules.uploads.models import MediaAsset
from app.modules.video_processing.models import Rendition
from app.modules.video_processing.plan import AUDIO_LOW_MAX_HEIGHT

AAC = "mp4a.40.2"
DEFAULT_H264 = f"avc1.42E01E,{AAC}"
MAX_STORED_ERRORS = 20


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat().replace("+00:00", "Z")


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


_BROWSERS = (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"))
_SYSTEMS = (
    ("Android", "Android"),
    ("iPhone", "iPhone"),
    ("iPad", "iPad"),
    ("Windows", "Windows"),
    ("Mac OS X", "Mac"),
    ("CrOS", "ChromeOS"),
    ("Linux", "Linux"),
)


def device_name(user_agent: str) -> str:
    """ "Chrome on Android": enough to tell a viewer which screens are playing."""
    browser = next((name for mark, name in _BROWSERS if mark in user_agent), None)
    if browser is None and "Safari/" in user_agent:
        browser = "Safari"
    system = next((name for mark, name in _SYSTEMS if mark in user_agent), None)
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "A browser"


# User agents that say they are a script, a crawler or a headless browser (D-115).
_AUTOMATED = re.compile(
    r"headless|phantomjs|selenium|webdriver|puppeteer|playwright|python-requests|python-httpx|"
    r"aiohttp|curl/|wget/|go-http-client|okhttp|java/|libwww|scrapy|\bbot\b|bot/|crawler|spider",
    re.IGNORECASE,
)


def automated(user_agent: str) -> bool:
    return not user_agent.strip() or bool(_AUTOMATED.search(user_agent))


def network_hash(settings: Settings, ip: str | None) -> str | None:
    """A keyed hash of the client's network, its /24 (IPv4) or /48 (IPv6), so payout checks can
    see many accounts on one network without the IP being stored (D-115)."""
    if not ip:
        return None
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return None
    prefix = 24 if address.version == 4 else 48
    network = ipaddress.ip_network(f"{address}/{prefix}", strict=False)
    key = f"network:{settings.data_encryption_key}".encode()
    return hmac.new(key, str(network).encode(), hashlib.sha256).hexdigest()[:16]


@dataclass
class Allowed:
    title: Title
    licence: Licence
    asset: MediaAsset
    profile: Profile | None
    episode: Episode | None = None
    # Its premiere is running (D-109): the session is watermarked (D-122).
    premiere_live: bool = False


ACCOUNT_MESSAGES = {
    "PROFILE_REQUIRED": ("Choose who is watching first.", 409),
    "ACCOUNT_CLOSING": (
        "Your account is set to be deleted. Cancel the deletion in Settings to keep watching.",
        403,
    ),
    "EMAIL_NOT_VERIFIED": ("Confirm your email address to start watching.", 403),
    "GUEST_NOT_ALLOWED": ("Sign in to watch this title.", 401),
    "DRM_REQUIRED": (
        "This title needs protected playback, which the web app doesn’t have yet. "
        "It will play in the Afterglow app for Android.",
        403,
    ),
    "VIDEO_NOT_READY": ("This title isn’t ready to play yet.", 409),
}


def _refuse(code: str, message: str | None = None) -> AppError:
    default, status = ACCOUNT_MESSAGES[code]
    return AppError(code, message or default, status)


async def _profile(db: AsyncSession, viewer: Viewer) -> Profile | None:
    if viewer.session is None or viewer.user is None:
        return None
    profile_id = viewer.session.profile_id
    profile = await db.get(Profile, profile_id) if profile_id else None
    if profile is None or profile.user_id != viewer.user.id:
        raise _refuse("PROFILE_REQUIRED")
    return profile


async def authorise(
    db: AsyncSession,
    viewer: Viewer,
    scope: Scope,
    key: str,
    episode_id: str | None = None,
    party_id: str | None = None,
) -> Allowed:
    """Rules 1-4 above, or the error that says which failed. A series plays an episode's own
    cut (D-079): the one asked for, else its first episode out."""
    title = await catalogue.require_available(db, key, scope)
    licence = await db.get(Licence, title.id)
    assert licence is not None  # require_available checked it
    if licence.drm_required:
        raise _refuse("DRM_REQUIRED")
    profile = await _profile(db, viewer)
    if viewer.user is None:
        if not licence.guest_playback:
            raise _refuse("GUEST_NOT_ALLOWED")
    else:
        if viewer.user.delete_after is not None:
            raise _refuse("ACCOUNT_CLOSING")
        if viewer.user.email_verified_at is None:
            raise _refuse("EMAIL_NOT_VERIFIED")
    episode = await pick_episode(db, title, episode_id)
    if episode is not None:
        asset_id, not_ready = episode.media_asset_id, "This episode isn’t ready to play yet."
    else:
        asset_id, not_ready = title.media_asset_id, None
    asset = await db.get(MediaAsset, asset_id) if asset_id else None
    if asset is None or asset.published_at is None or not asset.media_prefix:
        raise _refuse("VIDEO_NOT_READY", not_ready)
    # During its premiere a title plays only with a ticket (D-112); a party seat counts.
    gate = await premieres.check(db, viewer.user, title.id, party_id, _now())
    return Allowed(
        title=title,
        licence=licence,
        asset=asset,
        profile=profile,
        episode=episode,
        premiere_live=gate.ticket is not None,
    )


def _episode_order() -> tuple[Any, Any]:
    return Season.number, Episode.number


async def pick_episode(db: AsyncSession, title: Title, episode_id: str | None) -> Episode | None:
    """The episode to play, out for viewers (D-079); None for a film. A draft is not found; a
    scheduled episode says when it comes out."""
    if title.kind != "series":
        if episode_id is not None:
            raise AppError("EPISODE_NOT_FOUND", "This title has no episodes.", 404)
        return None
    at = _now()
    query = select(Episode).join(Season, Season.id == Episode.season_id)
    if episode_id is None:
        first = (
            await db.scalars(
                query.where(Season.title_id == title.id, episode_out(at))
                .order_by(*_episode_order())
                .limit(1)
            )
        ).first()
        if first is None:
            raise _refuse("VIDEO_NOT_READY", "No episodes are out yet.")
        return first
    found = (
        await db.scalars(query.where(Season.title_id == title.id, Episode.id == episode_id))
    ).first()
    if found is None or found.status == "draft":
        raise AppError("EPISODE_NOT_FOUND", "We could not find that episode.", 404)
    if not episode_is_out(found, at):
        assert found.publish_at is not None
        raise AppError(
            "EPISODE_NOT_RELEASED",
            "This episode isn’t out yet.",
            409,
            details={"releases_at": found.publish_at.isoformat().replace("+00:00", "Z")},
        )
    return found


async def episode_refs(
    db: AsyncSession, title: Title, episode: Episode
) -> tuple[EpisodeRef, EpisodeRef | None]:
    """The episode playing, and the next one out that has its cut, for the up-next card."""
    season = await db.get(Season, episode.season_id)
    assert season is not None
    current = EpisodeRef(
        id=episode.id, season=season.number, number=episode.number, title=episode.title
    )
    after = or_(
        Season.number > season.number,
        and_(Season.number == season.number, Episode.number > episode.number),
    )
    row = (
        await db.execute(
            select(Episode, Season.number)
            .join(Season, Season.id == Episode.season_id)
            .where(Season.title_id == title.id, episode_out(_now()), after)
            .order_by(*_episode_order())
            .limit(1)
        )
    ).first()
    if row is None or row[0].media_asset_id is None:
        return current, None
    nxt, number = row
    return current, EpisodeRef(id=nxt.id, season=number, number=nxt.number, title=nxt.title)


def _latest(rows: list[Rendition]) -> dict[str, Rendition]:
    """The finished rendition of each name (a retried job leaves older rows behind)."""
    out: dict[str, Rendition] = {}
    for r in rows:
        if r.status != "done":
            continue
        kept = out.get(r.name)
        if kept is None or (r.finished_at or _now()) > (kept.finished_at or _now()):
            out[r.name] = r
    return out


def _rel(prefix: str, key: str) -> str:
    return key[len(prefix) + 1 :] if key.startswith(prefix + "/") else key


def _audio_kbps(audio: list[Rendition], low: bool, field: str) -> int:
    pick = "low" if low else "high"
    return max((int(a.details.get(pick, {}).get(field) or 0) for a in audio), default=0)


def ladder(rows: dict[str, Rendition]) -> tuple[list[PlaybackRendition], dict[str, str], bool]:
    """Each video rung with what it costs (video + its audio group, as in the master
    playlist), the codecs string of each ladder's top rung, and whether AV1 is complete."""
    audio = [r for r in rows.values() if r.kind == "audio"]
    videos = sorted(
        (r for r in rows.values() if r.kind == "video"), key=lambda r: (r.stage, r.height or 0)
    )
    out: list[PlaybackRendition] = []
    codecs: dict[str, str] = {}
    for r in videos:
        rung = int(r.details.get("plan", {}).get("rung") or r.height or 0)
        low = rung <= AUDIO_LOW_MAX_HEIGHT
        codec = "av1" if r.stage == "av1" else "h264"
        out.append(
            PlaybackRendition(
                codec=codec,
                height=r.height or rung,
                average_bps=((r.avg_kbps or 0) + _audio_kbps(audio, low, "avg_kbps")) * 1000,
                peak_bps=((r.peak_kbps or 0) + _audio_kbps(audio, low, "peak_kbps")) * 1000,
            )
        )
        if r.codec_string:
            codecs[codec] = f"{r.codec_string},{AAC}" if audio else r.codec_string
    return out, codecs, bool(audio)


def playlists(
    asset: MediaAsset, base: Grant, renditions: list[PlaybackRendition], codecs: dict[str, str]
) -> list[SourceOut]:
    """One master playlist per codec (D-075): the player picks the ladder its device decodes
    well, and ABR then never switches codec mid-film. AV1 only once its whole ladder is done.
    A cut published before per-codec playlists existed plays its combined master as H.264."""
    masters = set(asset.extras.get("masters") or [])
    if "master_h264.m3u8" not in masters:
        return [
            SourceOut(
                codec="h264", url=base.url("master.m3u8"), codecs=codecs.get("h264", DEFAULT_H264)
            )
        ]
    out = [
        SourceOut(
            codec="h264", url=base.url("master_h264.m3u8"), codecs=codecs.get("h264", DEFAULT_H264)
        )
    ]
    if "master_av1.m3u8" in masters and "av1" in codecs:
        out.append(SourceOut(codec="av1", url=base.url("master_av1.m3u8"), codecs=codecs["av1"]))
    return out


def _sprite(asset: MediaAsset, base: Grant, duration: float) -> SpriteOut | None:
    sprite, vtt = asset.extras.get("sprite"), asset.extras.get("thumbnails")
    prefix = asset.media_prefix or ""
    if not isinstance(sprite, dict) or not isinstance(vtt, str):
        return None
    folder = _rel(prefix, vtt).rsplit("/", 1)[0]
    sheets = [base.url(f"{folder}/sprite_{i:03d}.jpg") for i in range(1, sprite["sheets"] + 1)]
    per_sheet = sprite["columns"] * sprite["rows"]
    count = min(math.ceil(duration / sprite["interval_sec"]), len(sheets) * per_sheet)
    return SpriteOut(
        url=sheets[0],
        sheets=sheets,
        interval_sec=sprite["interval_sec"],
        columns=sprite["columns"],
        rows=sprite["rows"],
        count=count,
        width=sprite["width"],
        height=sprite["height"],
    )


async def subtitles(db: AsyncSession, asset: MediaAsset, base: Grant) -> list[SubtitleOut]:
    """Ready tracks only (D-073): creator uploads as official, reviewed auto tracks as
    reviewed. Drafts, failures and withdrawn tracks are never listed."""
    rows = (
        await db.scalars(
            select(SubtitleTrack).where(
                SubtitleTrack.asset_id == asset.id,
                SubtitleTrack.status == "ready",
                SubtitleTrack.vtt_key.is_not(None),
            )
        )
    ).all()
    prefix = asset.media_prefix or ""
    out = [
        SubtitleOut(
            id=t.id,
            language=t.language,
            label=t.label,
            source="official" if t.origin == "upload" else "reviewed",
            url=base.url(_rel(prefix, t.vtt_key or "")),
        )
        for t in rows
    ]
    order = {"official": 0, "reviewed": 1, "auto": 2}
    return sorted(out, key=lambda s: (order[s.source], s.label))


NATIVE_TOKEN_MAX_SECONDS = 8 * 3600


def token_seconds(settings: Settings, engine: str, duration: float) -> int:
    """A native-HLS player keeps the token for the film plus an hour of pauses, up to 8 h."""
    if engine != "native":
        return settings.playback_token_seconds
    film = int(duration) + 3600
    return max(settings.playback_token_seconds, min(film, NATIVE_TOKEN_MAX_SECONDS))


def _grant(
    settings: Settings,
    asset: MediaAsset,
    session_id: str,
    seconds: int | None = None,
    max_height: int | None = None,
) -> Grant:
    expires = int(time.time()) + (seconds or settings.playback_token_seconds)
    return grant(
        settings.media_public_url,
        settings.media_keys,
        asset.media_prefix or "",
        session_id,
        expires,
        max_height,
    )


async def _stream_limit(db: AsyncSession, redis: Redis, user_id: uuid.UUID, limit: int) -> AppError:
    ids = await streams.active(redis, user_id, time.time(), 10**9)
    rows = (
        await db.execute(
            select(PlaybackSession.device, Title.title)
            .join(Title, Title.id == PlaybackSession.title_id)
            .where(PlaybackSession.id.in_(ids))
            .order_by(PlaybackSession.started_at)
        )
    ).all()
    where = ", ".join(f"{device} ({title})" for device, title in rows)
    screens = "screen" if limit == 1 else "screens"
    return AppError(
        "STREAM_LIMIT",
        f"You’re already watching on {limit} {screens}"
        + (f": {where}" if where else "")
        + ". Stop one of them to watch here. A screen closed without stopping frees up within "
        "a few minutes.",
        409,
        details={"limit": limit, "playing": [{"device": d, "title": t} for d, t in rows]},
    )


async def start(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    viewer: Viewer,
    scope: Scope,
    key: str,
    episode_id: str | None,
    user_agent: str,
    engine: str = "mse",
    city: str | None = None,
    party_id: str | None = None,
    ad_subject: str | None = None,
    client_ip: str | None = None,
) -> PlaybackSessionOut:
    allowed = await authorise(db, viewer, scope, key, episode_id, party_id)
    title, asset, episode = allowed.title, allowed.asset, allowed.episode
    session_id = f"ps_{secrets.token_hex(12)}"
    session_key = secrets.token_urlsafe(24)
    if viewer.user is not None and not await streams.claim(
        redis,
        viewer.user.id,
        session_id,
        time.time(),
        settings.playback_stale_seconds,
        settings.playback_stream_limit,
    ):
        raise await _stream_limit(db, redis, viewer.user.id, settings.playback_stream_limit)
    # "Watching now" for the title: Home's hero and Moments, the circle's count (D-077).
    await live.mark_watching(redis, title.id, session_id, settings.playback_stale_seconds)

    rows = _latest(
        list((await db.scalars(select(Rendition).where(Rendition.asset_id == asset.id))).all())
    )
    renditions, codecs, _ = ladder(rows)
    # Free plays up to FREE_MAX_HEIGHT, Premium up to PREMIUM_MAX_HEIGHT (D-110): the token
    # carries the cap and the edge enforces it; the player is only told the rungs it may use.
    ent = await entitlements.of(db, settings, viewer.user, allowed.profile)
    renditions = [r for r in renditions if r.height <= ent.max_height]
    if episode is not None:
        duration = episode.duration_sec or asset.duration_sec
        marks: Title | Episode = episode
        current, following = await episode_refs(db, title, episode)
    else:
        duration = title.duration_sec or asset.duration_sec
        marks, current, following = title, None, None
    base = _grant(
        settings, asset, session_id, token_seconds(settings, engine, duration), ent.max_height
    )
    sources = playlists(asset, base, renditions, codecs)
    offered = {s.codec for s in sources}
    renditions = [r for r in renditions if r.codec in offered]
    posters = asset.extras.get("posters") or []
    audio = sorted(
        (r for r in rows.values() if r.kind == "audio"),
        key=lambda r: (not r.is_default, r.position),
    )
    resume = None
    preference = None
    if allowed.profile is not None:
        progress = await db.get(WatchProgress, (allowed.profile.id, title.id))
        if progress is not None and episode is not None:
            mine = progress.episodes.get(episode.id)
            if isinstance(mine, dict) and not mine.get("finished"):
                resume = float(mine.get("position_sec") or 0) or None
        elif progress is not None and not progress.finished:
            resume = progress.position_sec
        raw = allowed.profile.preferences.get("subtitle_language")
        preference = raw if isinstance(raw, str) else None

    # A house pre-roll (D-111): free tier, from the beginning only, never in a party, at most
    # one every ADS_PREROLL_EVERY_MINUTES.
    ad = None
    if ent.ads and party_id is None and not resume:
        subject = str(viewer.user.id) if viewer.user else (ad_subject or session_id)
        choice = await ads.decide(db, redis, settings, ent, "preroll", scope.territory, subject)
        ad = ad_out(settings, choice) if choice else None
    db.add(
        PlaybackSession(
            id=session_id,
            key_hash=key_hash(session_key),
            user_id=viewer.user.id if viewer.user else None,
            profile_id=allowed.profile.id if allowed.profile else None,
            title_id=title.id,
            asset_id=asset.id,
            episode_id=episode.id if episode is not None else None,
            territory=scope.territory,
            device=device_name(user_agent)[:80],
            network_hash=network_hash(settings, client_ip),
            automated=automated(user_agent),
            last_seen_at=_now(),
            qoe_seq=0,
            played_seconds=0,
            credited_seconds=0,
            threshold_seconds=qualifying_seconds(duration),
            duration_sec=duration or None,
            watched_mask=0,
            city=city,
            rebuffer_seconds=0,
            rebuffer_count=0,
            bits_played=0,
            error_count=0,
            errors=[],
        )
    )
    # A premiere, or a title its producer protects: a code drawn over the picture (D-122).
    mark = None
    reason = await watermark.reason_for(db, title.id, allowed.premiere_live)
    if reason is not None:
        mark = watermark.display(
            await watermark.issue(
                db,
                reason=reason,
                session_id=session_id,
                user_id=viewer.user.id if viewer.user else None,
                profile_id=allowed.profile.id if allowed.profile else None,
                title_id=title.id,
                episode_id=episode.id if episode is not None else None,
                device=device_name(user_agent)[:80],
                territory=scope.territory,
                network_hash=network_hash(settings, client_ip),
                party_id=party_id,
            )
        )
    await db.commit()
    return PlaybackSessionOut(
        session_id=session_id,
        session_key=session_key,
        heartbeat_sec=settings.playback_heartbeat_seconds,
        token=base.token,
        title_id=title.id,
        slug=title.slug,
        title=title.title,
        kind=title.kind,
        episode=current,
        next_episode=following,
        duration_sec=duration,
        expires_at=_iso(base.expires_at),
        sources=sources,
        renditions=renditions,
        markers=MarkersOut(
            intro=(marks.intro_start, marks.intro_end)
            if marks.intro_start is not None and marks.intro_end is not None
            else None,
            recap=(marks.recap_start, marks.recap_end)
            if marks.recap_start is not None and marks.recap_end is not None
            else None,
            credits_start=marks.credits_start,
        ),
        thumbnails=_sprite(asset, base, duration),
        poster_url=base.url(_rel(asset.media_prefix or "", posters[0])) if posters else None,
        subtitles=await subtitles(db, asset, base),
        translatable_languages=[],
        audio_tracks=[
            LanguageOption(language=r.language or "und", label=r.label or r.name) for r in audio
        ],
        resume_position_sec=resume,
        preferences=PreferencesOut(subtitle_language=preference),
        max_height=ent.max_height,
        premium=ent.premium,
        ad=ad,
        watermark=mark,
    )


async def own_session(
    db: AsyncSession, viewer: Viewer, session_id: str, key: str
) -> PlaybackSession:
    """The session, locked, when the caller started it: the key matches, and a signed-in
    session is still the same account's."""
    row = (
        await db.scalars(
            select(PlaybackSession).where(PlaybackSession.id == session_id).with_for_update()
        )
    ).first()
    if row is None or not hmac.compare_digest(row.key_hash, key_hash(key)):
        raise AppError("PLAYBACK_SESSION_NOT_FOUND", "This playback session has ended.", 404)
    if row.user_id is not None and (viewer.user is None or viewer.user.id != row.user_id):
        raise AppError("PLAYBACK_SESSION_NOT_FOUND", "This playback session has ended.", 404)
    return row


QUALIFYING_SECONDS = 120
QUALIFYING_SHARE = 0.10
# Slack on the time since the last beat, for clocks and the network.
CREDIT_SLACK_SECONDS = 5


def qualifying_seconds(duration_sec: float | None) -> float:
    """Qualified watch time starts at 2 minutes, or 10% of a short film (D-090)."""
    if not duration_sec or duration_sec <= 0:
        return float(QUALIFYING_SECONDS)
    return round(min(float(QUALIFYING_SECONDS), duration_sec * QUALIFYING_SHARE), 3)


RETENTION_BUCKETS = 20
# Completion (D-091): credited play covered the twentieth that starts at 90% of the cut.
COMPLETION_BUCKET = 18


def watched_buckets(position_sec: float, credited: float, duration_sec: float) -> int:
    """The twentieths of the cut covered by `credited` seconds of play ending at the playhead
    (D-091), as a bit mask. Play is taken as continuous within one beat, so a seek inside a beat
    shifts at most that beat's time."""
    if duration_sec <= 0 or credited <= 0:
        return 0
    end = min(max(position_sec, 0.0), duration_sec)
    start = max(0.0, end - credited)
    size = duration_sec / RETENTION_BUCKETS
    first = min(RETENTION_BUCKETS - 1, int(start // size))
    last = min(RETENTION_BUCKETS - 1, int(max(start, end - 1e-6) // size))
    mask = 0
    for i in range(first, last + 1):
        mask |= 1 << i
    return mask


def credit(
    row: PlaybackSession, batch: QoeBatch | None, now: datetime, position_sec: float | None = None
) -> None:
    """Credits the play time of one batch on an authorised stream (D-090): at most the time
    since the session's last beat, so a client can't claim more than really passed; a batch
    already counted (same or older number) credits nothing. With the playhead position, marks
    the stretch of the cut that play covered (D-091)."""
    if batch is None or batch.played_sec <= 0:
        return
    since = max(0.0, (now - row.last_seen_at).total_seconds()) + CREDIT_SLACK_SECONDS
    granted = min(batch.played_sec, since)
    row.credited_seconds += granted
    if position_sec is not None and row.duration_sec:
        row.watched_mask = (row.watched_mask or 0) | watched_buckets(
            position_sec, granted, row.duration_sec
        )
    if row.qualified_at is None and row.credited_seconds >= row.threshold_seconds:
        row.qualified_at = now


def apply_qoe(row: PlaybackSession, batch: QoeBatch | None) -> None:
    """Adds one batch of quality-of-experience deltas, once: a repeated or older batch number
    changes nothing."""
    if batch is None or batch.seq <= row.qoe_seq:
        return
    row.qoe_seq = batch.seq
    if batch.codec and row.codec is None:
        row.codec = batch.codec
    if batch.startup_ms is not None and row.startup_ms is None:
        row.startup_ms = batch.startup_ms
    if batch.start_height and row.start_height is None:
        row.start_height = batch.start_height
    if batch.max_height:
        row.max_height = max(row.max_height or 0, batch.max_height)
    row.played_seconds += batch.played_sec
    row.rebuffer_seconds += batch.rebuffer_sec
    row.rebuffer_count += batch.rebuffer_count
    # A bitrate can't exceed what the ladder carries; cap what one batch may claim.
    row.bits_played += min(batch.bits, batch.played_sec * 100_000_000)
    row.error_count += len(batch.errors)
    room = MAX_STORED_ERRORS - len(row.errors)
    if room > 0 and batch.errors:
        row.errors = [*row.errors, *(e.model_dump() for e in batch.errors[:room])]


async def _end(db: AsyncSession, redis: Redis, row: PlaybackSession, reason: str) -> None:
    row.ended_at = row.ended_at or _now()
    row.end_reason = row.end_reason or reason
    await live.stop_watching(redis, row.title_id, row.id)
    if row.user_id is not None:
        await streams.release(redis, row.user_id, row.id)
        await streams.playing_again(redis, row.id)


async def heartbeat(
    db: AsyncSession,
    redis: Redis,
    settings: Settings,
    viewer: Viewer,
    scope: Scope,
    session_id: str,
    key: str,
    qoe: QoeBatch | None,
    playing: bool = True,
    position_sec: float | None = None,
) -> HeartbeatOut:
    row = await own_session(db, viewer, session_id, key)
    if row.ended_at is not None:
        await db.rollback()
        raise AppError("PLAYBACK_SESSION_NOT_FOUND", "This playback session has ended.", 404)
    fresh = qoe if qoe is not None and qoe.seq > row.qoe_seq else None
    apply_qoe(row, qoe)
    try:
        allowed = await authorise(db, viewer, scope, row.title_id, row.episode_id)
        if allowed.asset.id != row.asset_id:
            # A new cut replaced this one: finish on the old cut's token rules, then a new
            # session plays the new cut.
            allowed.asset = await db.get(MediaAsset, row.asset_id) or allowed.asset
    except AppError:
        # Refused: this beat's play time is not credited.
        row.last_seen_at = _now()
        await _end(db, redis, row, "refused")
        await db.commit()
        raise
    beat_at = _now()
    credit(row, fresh, beat_at, position_sec)
    row.last_seen_at = beat_at
    holds_screen = True
    if row.user_id is not None:
        now = time.time()
        if playing:
            await streams.playing_again(redis, row.id)
        else:
            ttl = settings.playback_paused_release_seconds + settings.playback_stale_seconds * 2
            paused = await streams.paused_for(redis, row.id, now, ttl)
            holds_screen = paused < settings.playback_paused_release_seconds
        if not holds_screen:
            # Paused long enough: the screen is free for another device until play is pressed.
            await streams.release(redis, row.user_id, row.id)
        elif not await streams.claim(
            redis,
            row.user_id,
            row.id,
            now,
            settings.playback_stale_seconds,
            settings.playback_stream_limit,
        ):
            # This stream went quiet or paused long enough to lose its slot, and others took
            # them: playing here again would be one stream too many.
            await _end(db, redis, row, "stale")
            await db.commit()
            raise await _stream_limit(db, redis, row.user_id, settings.playback_stream_limit)
    await live.mark_watching(redis, row.title_id, row.id, settings.playback_stale_seconds)
    ent = await entitlements.of(db, settings, viewer.user, allowed.profile)
    base = _grant(settings, allowed.asset, row.id, max_height=ent.max_height)
    await db.commit()
    return HeartbeatOut(
        token=base.token,
        expires_at=_iso(base.expires_at),
        heartbeat_sec=settings.playback_heartbeat_seconds,
        holds_screen=holds_screen,
    )


async def end(
    db: AsyncSession,
    redis: Redis,
    viewer: Viewer,
    session_id: str,
    key: str,
    qoe: QoeBatch | None,
    position_sec: float | None = None,
) -> None:
    row = await own_session(db, viewer, session_id, key)
    fresh = qoe if qoe is not None and qoe.seq > row.qoe_seq else None
    apply_qoe(row, qoe)
    if row.ended_at is None:
        # The last stretch since the previous beat, which authorised the stream (D-090).
        now = _now()
        credit(row, fresh, now, position_sec)
        row.last_seen_at = now
    await _end(db, redis, row, "ended")
    await db.commit()


LANGUAGE = re.compile(r"^(off|[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3})$")


async def set_subtitle_language(db: AsyncSession, profile: Profile, language: str | None) -> None:
    prefs = dict(profile.preferences)
    if language is None:
        prefs.pop("subtitle_language", None)
    else:
        prefs["subtitle_language"] = language
    profile.preferences = prefs
    await db.commit()
