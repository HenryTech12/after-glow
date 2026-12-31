"""Account settings (spec 8.15, 10): notifications per category x channel, quiet hours, privacy."""

import re
import uuid
from datetime import datetime, time
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import field_errors
from app.modules.users.models import NotificationPref, UserSettings

CATEGORIES = (
    "party_invites",
    "party_reminders",
    "new_episodes",
    "replies_mentions",
    "requests",
    "studio",
    "groups",
    "weekly_picks",
)
CHANNELS = ("in_app", "push", "email")
# (in_app, push, email). Weekly picks is an opt-in, email-only digest (spec 10).
DEFAULTS: dict[str, tuple[bool, bool, bool]] = {
    "party_invites": (True, True, True),
    "party_reminders": (True, True, False),
    "new_episodes": (True, True, False),
    "replies_mentions": (True, True, False),
    # A film you asked for has arrived (D-092): asked for, so emailed by default.
    "requests": (True, True, True),
    # Producers (P1): what the Studio decided about an application or a submitted title.
    "studio": (True, True, True),
    # Group posts (D-146): grouped in the bell; push and the email digest only if asked for.
    "groups": (True, False, False),
    "weekly_picks": (False, False, False),
}
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
CIRCLE_MODES = ("private", "anonymous", "public")
WHO_CAN_INVITE = ("everyone", "following", "nobody")
HISTORY = ("only_me", "following")


class QuietHours(BaseModel):
    enabled: bool
    start: str
    end: str
    timezone: str


class Privacy(BaseModel):
    circle_mode: Literal["private", "anonymous", "public"]
    who_can_invite: Literal["everyone", "following", "nobody"]
    # With "following": invites from anyone else arrive as Party requests (D-083), unless
    # this is off; then they are dropped.
    party_requests: bool = True
    history_visibility: Literal["only_me", "following"]


class AccountSettings(BaseModel):
    notifications: dict[str, dict[str, bool]]
    quiet_hours: QuietHours
    privacy: Privacy


def _obj(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def valid_timezone(value: object) -> bool:
    if not isinstance(value, str) or not value or len(value) > 64:
        return False
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


async def load(db: AsyncSession, user_id: uuid.UUID) -> AccountSettings:
    row = await db.get(UserSettings, user_id)
    prefs = await db.scalars(select(NotificationPref).where(NotificationPref.user_id == user_id))
    notifications = {cat: dict(zip(CHANNELS, DEFAULTS[cat], strict=True)) for cat in CATEGORIES}
    for pref in prefs:
        if pref.category in notifications and pref.channel in CHANNELS:
            notifications[pref.category][pref.channel] = pref.enabled
    row = row or UserSettings(
        user_id=user_id,
        quiet_enabled=False,
        quiet_start="22:00",
        quiet_end="07:00",
        timezone="Africa/Lagos",
        circle_mode="private",
        who_can_invite="following",
        party_requests=True,
        history_visibility="only_me",
    )
    return AccountSettings(
        notifications=notifications,
        quiet_hours=QuietHours(
            enabled=row.quiet_enabled,
            start=row.quiet_start,
            end=row.quiet_end,
            timezone=row.timezone,
        ),
        privacy=Privacy(
            circle_mode=row.circle_mode,
            who_can_invite=row.who_can_invite,
            party_requests=row.party_requests,
            history_visibility=row.history_visibility,
        ),
    )


async def save(db: AsyncSession, user_id: uuid.UUID, body: dict[str, Any]) -> AccountSettings:
    """Replaces the settings with `body`; anything left out takes its default (as the mock)."""
    errors: dict[str, str] = {}
    notifications = {cat: dict(zip(CHANNELS, DEFAULTS[cat], strict=True)) for cat in CATEGORIES}
    sent = _obj(body.get("notifications"))
    for cat in CATEGORIES:
        channels = _obj(sent.get(cat))
        for ch in CHANNELS:
            if isinstance(channels.get(ch), bool):
                notifications[cat][ch] = channels[ch]
    notifications["weekly_picks"]["in_app"] = False
    notifications["weekly_picks"]["push"] = False

    quiet = _obj(body.get("quiet_hours"))
    enabled = quiet.get("enabled") is True
    start, end, tz = "22:00", "07:00", "Africa/Lagos"
    if "start" in quiet:
        if isinstance(quiet["start"], str) and TIME_RE.match(quiet["start"]):
            start = quiet["start"]
        else:
            errors["start"] = "Use a time like 22:00."
    if "end" in quiet:
        if isinstance(quiet["end"], str) and TIME_RE.match(quiet["end"]):
            end = quiet["end"]
        else:
            errors["end"] = "Use a time like 07:00."
    if "timezone" in quiet:
        if valid_timezone(quiet["timezone"]):
            tz = quiet["timezone"]
        else:
            errors["timezone"] = "Unknown time zone."

    privacy = _obj(body.get("privacy"))

    def pick(field: str, options: tuple[str, ...], default: str) -> str:
        value = privacy.get(field)
        if value is None:
            return default
        if value in options:
            return str(value)
        errors[field] = "Choose one of the options."
        return default

    circle = pick("circle_mode", CIRCLE_MODES, "private")
    invite = pick("who_can_invite", WHO_CAN_INVITE, "following")
    history = pick("history_visibility", HISTORY, "only_me")
    requests = privacy.get("party_requests", True)
    if not isinstance(requests, bool):
        errors["party_requests"] = "Choose on or off."
        requests = True
    if errors:
        raise field_errors(errors)

    row = await db.get(UserSettings, user_id)
    if row is None:
        row = UserSettings(user_id=user_id)
        db.add(row)
    row.quiet_enabled, row.quiet_start, row.quiet_end, row.timezone = enabled, start, end, tz
    row.circle_mode, row.who_can_invite, row.history_visibility = circle, invite, history
    row.party_requests = requests
    await db.execute(delete(NotificationPref).where(NotificationPref.user_id == user_id))
    db.add_all(
        NotificationPref(user_id=user_id, category=cat, channel=ch, enabled=value)
        for cat, channels in notifications.items()
        for ch, value in channels.items()
        if value != DEFAULTS[cat][CHANNELS.index(ch)]
    )
    await db.flush()
    return await load(db, user_id)


# What the email preference centre can change (D-143): every category with an email channel.
EMAIL_CATEGORIES = CATEGORIES


async def set_email(db: AsyncSession, user_id: uuid.UUID, wanted: dict[str, bool]) -> None:
    """Turns the email channel of the named categories on or off, leaving every other
    preference as it is. Does not commit."""
    for cat, value in wanted.items():
        if cat not in EMAIL_CATEGORIES:
            continue
        await db.execute(
            delete(NotificationPref).where(
                NotificationPref.user_id == user_id,
                NotificationPref.category == cat,
                NotificationPref.channel == "email",
            )
        )
        if value != DEFAULTS[cat][CHANNELS.index("email")]:
            db.add(NotificationPref(user_id=user_id, category=cat, channel="email", enabled=value))
    await db.flush()


def in_quiet_hours(quiet: QuietHours, at: datetime) -> bool:
    if not quiet.enabled:
        return False
    local = at.astimezone(ZoneInfo(quiet.timezone)).time()
    start = time.fromisoformat(quiet.start)
    end = time.fromisoformat(quiet.end)
    if start == end:
        return False
    if start < end:
        return start <= local < end
    return local >= start or local < end
