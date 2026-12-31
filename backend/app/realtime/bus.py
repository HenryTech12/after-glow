"""The realtime bus (spec 14, D-077): every event for a channel is appended to a Redis stream,
which keeps the last REALTIME_BACKLOG events for reconnect backfill and for polling, and then
published on Redis pub/sub, which every API process fans out to its own WebSockets. An event's
id is its stream id, so a client that knows the last id it saw can ask for what it missed."""

import json
import re
from dataclasses import dataclass
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import ResponseError

CHANNEL = re.compile(r"^(circle|party|group):([A-Za-z0-9_-]{1,64})$")
STREAM_ID = re.compile(r"^\d{1,20}-\d{1,20}$")


def stream_key(channel: str) -> str:
    return f"rts:{channel}"


def pubsub_key(channel: str) -> str:
    return f"rt:{channel}"


def parse_channel(channel: str) -> tuple[str, str] | None:
    """("circle", title_id), ("party", party_id) or ("group", group_id) for a channel this
    server serves, or None."""
    match = CHANNEL.match(channel)
    return (match.group(1), match.group(2)) if match else None


async def publish(redis: Redis, channel: str, event: dict[str, Any], backlog: int) -> str:
    """Stores the event for backfill, then sends it to every process; returns its id."""
    body = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    event_id = await redis.xadd(stream_key(channel), {"e": body}, maxlen=backlog, approximate=True)
    key = event_id.decode() if isinstance(event_id, bytes) else str(event_id)
    await redis.publish(pubsub_key(channel), f"{key} {body}")
    return key


async def send_transient(redis: Redis, channel: str, event: dict[str, Any]) -> None:
    """Sends an event that is not kept for backfill (reaction totals, presence)."""
    body = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    await redis.publish(pubsub_key(channel), f"- {body}")


@dataclass
class Backfill:
    events: list[tuple[str, dict[str, Any]]]
    last_id: str
    # True when `since` is older than the oldest kept event: the client must reload instead.
    gap: bool


def _decode(raw: Any) -> str:
    return raw.decode() if isinstance(raw, bytes) else str(raw)


def _older(a: str, b: str) -> bool:
    ams, aseq = (int(x) for x in a.split("-"))
    bms, bseq = (int(x) for x in b.split("-"))
    return (ams, aseq) < (bms, bseq)


async def since(redis: Redis, channel: str, last_id: str | None, limit: int) -> Backfill:
    """Events after `last_id` (all kept ones when None), oldest first, at most `limit`."""
    key = stream_key(channel)
    if last_id is not None and not STREAM_ID.match(last_id):
        last_id = None
    start = f"({last_id}" if last_id else "-"
    rows = await redis.xrange(key, min=start, max="+", count=limit) or []
    events = []
    for raw_id, fields in rows:
        body = (fields or {}).get(b"e") or (fields or {}).get("e")
        if body is None:
            continue
        events.append((_decode(raw_id), json.loads(_decode(body))))
    gap = last_id is not None and await _trimmed_after(redis, key, last_id)
    newest = events[-1][0] if events else (last_id or await latest_id(redis, channel))
    return Backfill(events=events, last_id=newest, gap=gap)


async def _trimmed_after(redis: Redis, key: str, last_id: str) -> bool:
    """Whether events after `last_id` may have been trimmed: it is no longer kept, and the
    oldest kept event is newer. Conservative: the client then reloads instead of trusting a
    partial backfill (a reload is always safe)."""
    still = await redis.xrange(key, min=last_id, max=last_id, count=1)
    if still:
        return False
    try:
        info = await redis.xinfo_stream(key)
    except ResponseError:
        return False  # no stream: nothing was ever sent, so nothing was missed
    if int(info.get("entries-added", 0)) <= int(info.get("length", 0)):
        return False  # never trimmed: every event since the start is still kept
    first = await redis.xrange(key, min="-", max="+", count=1) or []
    return bool(first) and _older(last_id, _decode(first[0][0]))


async def latest_id(redis: Redis, channel: str) -> str:
    rows = await redis.xrevrange(stream_key(channel), max="+", min="-", count=1) or []
    return _decode(rows[0][0]) if rows else "0-0"
