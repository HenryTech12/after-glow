"""The WebSocket gateway (spec 14, D-077): /api/v1/ws.

One socket per browser tab carries every channel it subscribes to. Messages are JSON under
1 KB, `{type, channel, ...}`.

Client to server:
- `{"type":"subscribe","channel":"circle:{title}","since":id?,"at":sec,"rate":"low"?}`
  Authorised like the HTTP read (territory, age ceiling, circles on for the profile). With
  `since`, the events missed after that id are sent first; when too many were missed the
  server sends `resync` and the client reloads the window. `rate: "low"` (Data Saver) sends
  updates in one batch every LOW_RATE_SECONDS and leaves out reaction bursts.
- `{"type":"position","channel":...,"at":sec}`: where the viewer is in the film. Comments
  further on than the viewer are not sent (the spoiler-safe window holds on the wire too).
- `{"type":"unsubscribe","channel":...}`, `{"type":"ping"}`.

Server to client: `comment`, `removed`, `reactions`, `presence`, `resync`, `error`, `pong`,
and `batch` (several of these at once, for `rate: "low"`). Every kept event carries `id`.

Sockets per signed-in account and per guest IP are capped (limits.py): one past the cap is
accepted only to be told why, with an `error` frame (`CONNECTION_LIMIT_ACCOUNT` or
`CONNECTION_LIMIT_IP`) and close code 4429; the client then polls instead.

Each API process has one hub: a single Redis pub/sub connection subscribed to the channels
its sockets use, fanning each message out through a bounded queue per socket, so one slow
phone never holds up the others (a socket whose queue fills is closed and reconnects with
backfill).
"""

import asyncio
import contextlib
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, cast

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from redis.asyncio import Redis
from redis.asyncio.client import PubSub

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.errors import AppError
from app.modules.auth import sessions
from app.modules.auth.deps import Viewer
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.router import territory_of
from app.modules.circles import live
from app.modules.circles import service as circles
from app.realtime import bus, limits

log = logging.getLogger(__name__)
router = APIRouter(prefix=API_PREFIX, tags=["realtime"])

MAX_FRAME = 1024
MAX_CHANNELS = 4
QUEUE_SIZE = 256
BACKFILL_LIMIT = 200
# Comments this far beyond the viewer's position are still sent: they show as the viewer gets
# there, without waiting for the next window load.
AHEAD_SEC = 30
LOW_RATE_SECONDS = 15
PRESENCE_SECONDS = 15
# Frames a client may send in RATE_WINDOW seconds before the socket is closed.
CLIENT_FRAMES = 40
RATE_WINDOW = 10


def for_viewer(event: dict[str, Any], at: float, blocked: set[str]) -> dict[str, Any] | None:
    """The event as this viewer may see it, or None: comments by people they blocked, and
    comments further on in the film than they are, are not sent. The author's id, which
    the gateway needs for blocks, never leaves the server."""
    shown = {k: v for k, v in event.items() if k != "user"}
    if event.get("type") == "comment":
        if event.get("user") in blocked:
            return None
        comment = event.get("comment") or {}
        if (
            comment.get("thread") == "scene"
            and float(comment.get("movie_time_sec", 0)) > at + AHEAD_SEC
        ):
            return None
    return shown


@dataclass
class Subscription:
    channel: str
    title_id: str
    at: float
    low: bool
    blocked: set[str]
    pending: list[dict[str, Any]] = field(default_factory=list)
    flushed: float = field(default_factory=time.monotonic)


@dataclass(eq=False)
class Connection:
    socket: WebSocket
    queue: "asyncio.Queue[str | None]" = field(
        default_factory=lambda: asyncio.Queue(maxsize=QUEUE_SIZE)
    )
    subs: dict[str, Subscription] = field(default_factory=dict)

    def offer(self, frame: str) -> bool:
        try:
            self.queue.put_nowait(frame)
        except asyncio.QueueFull:
            return False
        return True

    def overflow(self) -> None:
        """Too far behind to catch up: drop what waits and close; the client reconnects and
        backfills from the last id it saw."""
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)


class Hub:
    def __init__(self, redis: Redis, settings: Settings) -> None:
        self.redis = redis
        self.settings = settings
        self.local: dict[str, set[Connection]] = {}
        self.pubsub: PubSub | None = None
        self.tasks: list[asyncio.Task[None]] = []
        self.lock = asyncio.Lock()
        # This process's sockets' connection leases, renewed while they are open.
        self.leases: dict[Connection, limits.Lease] = {}

    async def start(self) -> None:
        self.pubsub = self.redis.pubsub(ignore_subscribe_messages=True)
        self.tasks = [
            asyncio.create_task(self._listen(), name="realtime-listen"),
            asyncio.create_task(self._tick(), name="realtime-tick"),
        ]

    async def stop(self) -> None:
        for task in self.tasks:
            task.cancel()
        for task in self.tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        if self.pubsub is not None:
            await self.pubsub.aclose()

    async def join(self, conn: Connection, channel: str) -> None:
        async with self.lock:
            members = self.local.setdefault(channel, set())
            if not members and self.pubsub is not None:
                await self.pubsub.subscribe(bus.pubsub_key(channel))
            members.add(conn)

    async def leave(self, conn: Connection, channel: str) -> None:
        async with self.lock:
            members = self.local.get(channel)
            if members is None:
                return
            members.discard(conn)
            if not members:
                del self.local[channel]
                if self.pubsub is not None:
                    await self.pubsub.unsubscribe(bus.pubsub_key(channel))

    def deliver(self, channel: str, event_id: str | None, event: dict[str, Any]) -> None:
        for conn in list(self.local.get(channel, ())):
            sub = conn.subs.get(channel)
            if sub is None:
                continue
            shown = for_viewer(event, sub.at, sub.blocked)
            if shown is None:
                continue
            if event_id is not None:
                shown["id"] = event_id
            if sub.low:
                if shown.get("type") != "reactions":
                    sub.pending.append(shown)
                continue
            if not conn.offer(json.dumps(shown, separators=(",", ":"), ensure_ascii=False)):
                conn.overflow()

    async def _listen(self) -> None:
        assert self.pubsub is not None
        while True:
            try:
                if not self.local:
                    await asyncio.sleep(0.05)
                    continue
                message = await self.pubsub.get_message(timeout=1.0)
                if message is None or message.get("type") != "message":
                    continue
                channel = _decode(message["channel"]).removeprefix("rt:")
                head, _, body = _decode(message["data"]).partition(" ")
                self.deliver(channel, None if head == "-" else head, json.loads(body))
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("realtime listener failed; resubscribing")
                await asyncio.sleep(1)
                await self._resubscribe()

    async def _resubscribe(self) -> None:
        async with self.lock:
            if self.pubsub is not None:
                with contextlib.suppress(Exception):
                    await self.pubsub.aclose()
            self.pubsub = self.redis.pubsub(ignore_subscribe_messages=True)
            for channel in self.local:
                await self.pubsub.subscribe(bus.pubsub_key(channel))

    async def _tick(self) -> None:
        """Reaction totals every REALTIME_REACTION_FLUSH_MS, presence every PRESENCE_SECONDS,
        Data Saver batches every LOW_RATE_SECONDS."""
        every = self.settings.realtime_reaction_flush_ms / 1000
        last_presence = 0.0
        last_renew = time.monotonic()
        while True:
            await asyncio.sleep(every)
            try:
                if time.monotonic() - last_renew >= limits.RENEW_SECONDS:
                    last_renew = time.monotonic()
                    await limits.renew(self.redis, list(self.leases.values()))
                channels = list(self.local)
                for channel in channels:
                    title_id = channel.split(":", 1)[1]
                    counts = await live.take_reactions(self.redis, title_id)
                    if counts:
                        await bus.send_transient(
                            self.redis,
                            channel,
                            {"type": "reactions", "channel": channel, "counts": counts},
                        )
                now = time.monotonic()
                if now - last_presence >= PRESENCE_SECONDS:
                    last_presence = now
                    counts_now = await live.watching_many(
                        self.redis,
                        [c.split(":", 1)[1] for c in channels],
                        self.settings.playback_stale_seconds,
                    )
                    for channel in channels:
                        viewers = counts_now.get(channel.split(":", 1)[1], 0)
                        self._local_send(
                            channel, {"type": "presence", "channel": channel, "viewers": viewers}
                        )
                self._flush_low(now)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("realtime tick failed")

    def _local_send(self, channel: str, event: dict[str, Any]) -> None:
        frame = json.dumps(event, separators=(",", ":"))
        for conn in list(self.local.get(channel, ())):
            sub = conn.subs.get(channel)
            if sub is None:
                continue
            if sub.low:
                # Data Saver: the latest count rides along with the next batch.
                sub.pending = [e for e in sub.pending if e.get("type") != "presence"]
                sub.pending.append(event)
            else:
                conn.offer(frame)

    def _flush_low(self, now: float) -> None:
        for members in list(self.local.values()):
            for conn in list(members):
                for sub in conn.subs.values():
                    if not sub.low or now - sub.flushed < LOW_RATE_SECONDS:
                        continue
                    sub.flushed = now
                    if sub.pending:
                        batch = {"type": "batch", "channel": sub.channel, "events": sub.pending}
                        sub.pending = []
                        conn.offer(json.dumps(batch, separators=(",", ":"), ensure_ascii=False))


def _decode(raw: Any) -> str:
    return raw.decode() if isinstance(raw, bytes) else str(raw)


def _origin_allowed(ws: WebSocket, settings: Settings) -> bool:
    """Browsers send cookies with a WebSocket from any page, so only our own web app's
    origins may open one (cross-site WebSocket hijacking)."""
    origin = ws.headers.get("origin")
    if origin is None:
        return True  # not a browser: carries no ambient cookie
    allowed = set(settings.cors_origins) | {settings.public_web_url}
    return origin.rstrip("/") in {o.rstrip("/") for o in allowed}


def _ip(ws: WebSocket) -> str:
    # Behind a proxy, uvicorn's --forwarded-allow-ips sets the client from X-Forwarded-For.
    return ws.client.host if ws.client else "unknown"


async def _viewer(ws: WebSocket, settings: Settings) -> tuple[Viewer, Scope, Any]:
    db_session = ws.app.state.db.sessionmaker()
    token = ws.cookies.get(settings.session_cookie_name)
    async with db_session as db:
        found = await sessions.find(db, settings, token) if token else None
        viewer = Viewer(session=found[0], user=found[1]) if found else Viewer(None, None)
        reader = await circles.reader_of(db, viewer)
    ceiling = reader.profile.max_age if reader.profile else None
    scope = Scope(territory=territory_of(cast(Request, ws), settings), ceiling=ceiling)
    return viewer, scope, reader


@router.websocket("/ws")
async def websocket(ws: WebSocket) -> None:
    settings: Settings = ws.app.state.settings
    hub: Hub = ws.app.state.hub
    if not _origin_allowed(ws, settings):
        await ws.close(code=1008)
        return
    await ws.accept()
    who, scope, reader = await _viewer(ws, settings)
    redis: Redis = ws.app.state.redis
    lease = await limits.take(redis, settings, who.user.id if who.user else None, _ip(ws))
    if isinstance(lease, limits.Refused):
        refusal = {"type": "error", "code": lease.code, "message": lease.message}
        with contextlib.suppress(Exception):
            await ws.send_text(json.dumps({**refusal, "limit": lease.limit}))
            await ws.close(code=limits.CLOSE_CODE, reason=lease.code)
        return
    conn = Connection(socket=ws)
    hub.leases[conn] = lease
    writer = asyncio.create_task(_write(conn))
    frames: list[float] = []
    try:
        while True:
            raw = await ws.receive_text()
            now = time.monotonic()
            frames = [t for t in frames if now - t < RATE_WINDOW] + [now]
            if len(raw) > MAX_FRAME or len(frames) > CLIENT_FRAMES:
                await ws.close(code=1008)
                break
            try:
                message = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(message, dict):
                continue
            await _handle(ws, hub, conn, reader, scope, message)
    except WebSocketDisconnect:
        pass
    finally:
        hub.leases.pop(conn, None)
        with contextlib.suppress(Exception):
            await limits.release(redis, lease)
        for channel in list(conn.subs):
            await hub.leave(conn, channel)
        conn.subs.clear()
        writer.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await writer


async def _write(conn: Connection) -> None:
    while True:
        frame = await conn.queue.get()
        if frame is None:
            with contextlib.suppress(Exception):
                await conn.socket.close(code=1013)
            return
        await conn.socket.send_text(frame)


def _number(value: Any, default: float = 0.0) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return n if 0 <= n <= 86_400 else default


async def _handle(
    ws: WebSocket,
    hub: Hub,
    conn: Connection,
    reader: circles.Reader,
    scope: Scope,
    message: dict[str, Any],
) -> None:
    kind = message.get("type")
    channel = message.get("channel")
    if kind == "ping":
        conn.offer('{"type":"pong"}')
        return
    if not isinstance(channel, str):
        return
    if kind == "position":
        sub = conn.subs.get(channel)
        if sub is not None:
            sub.at = _number(message.get("at"), sub.at)
        return
    if kind == "unsubscribe":
        if conn.subs.pop(channel, None) is not None:
            await hub.leave(conn, channel)
        return
    if kind != "subscribe":
        return
    parsed = bus.parse_channel(channel)
    if parsed is None or (len(conn.subs) >= MAX_CHANNELS and channel not in conn.subs):
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": "CHANNEL_REFUSED"}))
        return
    settings: Settings = ws.app.state.settings
    redis: Redis = ws.app.state.redis
    try:
        async with ws.app.state.db.sessionmaker() as db:
            title = await circles.open_title(db, reader, scope, parsed[1])
            blocked_users = await circles.blocked_by(db, reader.user_id)
    except AppError as err:
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": err.code}))
        return
    real = circles.channel(title.id)
    sub = Subscription(
        channel=real,
        title_id=title.id,
        at=_number(message.get("at")),
        low=message.get("rate") == "low",
        blocked={circles.author_id(settings, b) for b in blocked_users},
    )
    since = message.get("since")
    conn.subs[real] = sub
    await hub.join(conn, real)
    if isinstance(since, str):
        backfill = await bus.since(redis, real, since, BACKFILL_LIMIT)
        if backfill.gap:
            conn.offer(json.dumps({"type": "resync", "channel": real}))
        else:
            for event_id, event in backfill.events:
                shown = for_viewer(event, sub.at, sub.blocked)
                if shown is not None:
                    shown["id"] = event_id
                    conn.offer(json.dumps(shown, separators=(",", ":"), ensure_ascii=False))
    viewers = await live.watching(redis, title.id, settings.playback_stale_seconds)
    conn.offer(json.dumps({"type": "presence", "channel": real, "viewers": viewers}))
