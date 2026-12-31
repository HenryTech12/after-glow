"""The daily send cap (D-063), counted in Redis per quota day (UTC).

Security email always goes out. Party email stops when only the security reserve is left; bulk
email stops earlier, keeping the party reserve too. What stops is held to the next quota day.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from redis import Redis

from app.core.config import Settings

logger = logging.getLogger("afterglow.email")

Priority = Literal["security", "party", "bulk"]
PRIORITIES: tuple[Priority, ...] = ("security", "party", "bulk")
QUEUE: dict[Priority, str] = {
    "security": "email_security",
    "party": "email_party",
    "bulk": "email_bulk",
}


def day_key(now: datetime) -> str:
    return f"email:sent:{now.astimezone(UTC):%Y-%m-%d}"


def next_day_start(now: datetime) -> datetime:
    day = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return day + timedelta(days=1, minutes=5)


def limit_for(priority: Priority, settings: Settings) -> int | None:
    """Sends already counted today at which this priority waits; None: never waits."""
    if priority == "security":
        return None
    if priority == "party":
        return settings.email_daily_cap - settings.email_security_reserve
    return settings.email_daily_cap - settings.email_security_reserve - settings.email_party_reserve


def try_reserve(redis: Redis, priority: Priority, settings: Settings, now: datetime) -> bool:
    """Counts one send for today if this priority may send now; returns whether it may."""
    key = day_key(now)
    limit = limit_for(priority, settings)
    if limit is None:
        count = redis.incr(key)
    else:
        # Check and count in one step, so concurrent workers never pass the limit together.
        count = redis.eval(
            "local c = tonumber(redis.call('GET', KEYS[1]) or '0') "
            "if c >= tonumber(ARGV[1]) then return -1 end "
            "return redis.call('INCR', KEYS[1])",
            1,
            key,
            limit,
        )
        if int(count) == -1:
            return False
    if int(count) == 1:
        redis.expire(key, 60 * 60 * 48)
    if int(count) == warn_at(settings):
        # Once a day: the count passes this value exactly once.
        logger.warning(
            "email_cap_near",
            extra={"sent_today": int(count), "cap": settings.email_daily_cap},
        )
    return True


def release(redis: Redis, now: datetime) -> None:
    """Gives back a counted send that did not go out (the provider failed)."""
    redis.decr(day_key(now))


def sent_today(redis: Redis, now: datetime) -> int:
    value = redis.get(day_key(now))
    return int(value) if value else 0


def warn_at(settings: Settings) -> int:
    """The send that logs `email_cap_near`: EMAIL_CAP_WARN_PERCENT of the room low-priority
    email has (the cap less both reserves), so the warning comes before digests start waiting,
    not after."""
    room = limit_for("bulk", settings) or settings.email_daily_cap
    return max(1, -(-room * settings.email_cap_warn_percent // 100))


@dataclass(frozen=True)
class Status:
    """How close today is to the cap (D-143), for the Studio and `app.cli email-status`."""

    day: str
    sent: int
    cap: int
    percent: int
    # ok | near (past EMAIL_CAP_WARN_PERCENT) | party_only (bulk waits) | security_only
    level: str
    bulk_left: int
    party_left: int
    resets_at: datetime


def status(redis: Redis, settings: Settings, now: datetime) -> Status:
    return status_of(sent_today(redis, now), settings, now)


def status_of(sent: int, settings: Settings, now: datetime) -> Status:
    cap = settings.email_daily_cap
    bulk_limit = limit_for("bulk", settings) or 0
    party_limit = limit_for("party", settings) or 0
    if sent >= party_limit:
        level = "security_only"
    elif sent >= bulk_limit:
        level = "party_only"
    elif sent >= warn_at(settings):
        level = "near"
    else:
        level = "ok"
    day = now.astimezone(UTC)
    return Status(
        day=f"{day:%Y-%m-%d}",
        sent=sent,
        cap=cap,
        percent=min(100, round(sent * 100 / cap)) if cap else 100,
        level=level,
        bulk_left=max(0, bulk_limit - sent),
        party_left=max(0, party_limit - sent),
        resets_at=day.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1),
    )
