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

Party channels (`party:{id}`, D-080) are for members in the room only. On subscribe the
server sends the current `sync` (the host's playback with the server's time) and `presence`
(who is in the room); then `sync`, `chat`, `chat_removed`, `reaction`, `typing`, `presence` and
`party` (the party changed: reload it). The client may send `{"type":"typing","channel":...}`.
Data Saver leaves out reactions and typing, but never delays sync or chat. A ping may carry
`t` (the client's clock); the pong returns it with `server` (ms) for clock-offset estimates,
and, when the ping names a channel the socket listens to, on that channel.

Group channels (`group:{id}`, D-137) are for members only: `subscribed`, then `post`,
`changed` (reload the posts) and `post_removed`. Posts by people the reader blocked are not sent.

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
import uuid
from dataclasses import dataclass, field
from typing import Any, cast

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from redis.asyncio import Redis
from redis.asyncio.client import PubSub

from app.core.api import API_PREFIX
from app.core.config import Settings
from app.core.deps import edge_client_ip
from app.core.errors import AppError
from app.modules.auth import sessions
from app.modules.auth.deps import Viewer
from app.modules.catalogue.cache import Scope
from app.modules.catalogue.models import Title
from app.modules.catalogue.router import territory_of
from app.modules.circles import live
from app.modules.circles import service as circles
from app.modules.community import service as community
from app.modules.parties import presence as party_presence
from app.modules.parties import service as parties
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
    if event.get("type") == "chat" and event.get("user") in blocked:
        return None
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
    # Party rooms: the member's profile id (presence) and their public person id.
    member: str | None = None
    person: str | None = None
    name: str = ""
    # Group channels: the reader's mutes (blocks are in `blocked`), both as person ids.
    group: bool = False
    muted: set[str] = field(default_factory=set)

    @property
    def party(self) -> bool:
        return self.member is not None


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
        # Set by the app at startup: party rooms are settled from the hub's tick.
        self.db_sessionmaker: Any = None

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
            shown = (
                community.event_for(event, community.Hidden(sub.blocked, sub.muted))
                if sub.group
                else for_viewer(event, sub.at, sub.blocked)
            )
            if shown is None:
                continue
            if event_id is not None:
                shown["id"] = event_id
            if sub.party:
                if sub.low and shown.get("type") in ("reaction", "typing"):
                    continue
                if shown.get("type") == "typing" and shown.get("by") == sub.person:
                    continue
            elif sub.low and not sub.group:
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
                channels = [c for c in self.local if c.startswith("circle:")]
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
                    await self._parties()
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

    async def _parties(self) -> None:
        """Keeps this process's party members present, tells each room who is in it, and
        settles rooms whose host has gone quiet (the role moves on)."""
        rooms: dict[str, set[str]] = {}
        for channel, members in list(self.local.items()):
            if not channel.startswith("party:"):
                continue
            for conn in list(members):
                sub = conn.subs.get(channel)
                if sub is not None and sub.member is not None:
                    rooms.setdefault(sub.title_id, set()).add(sub.member)
        for party_id, here in rooms.items():
            for member in here:
                await party_presence.touch(self.redis, party_id, member)
            await publish_presence(self.redis, self.settings, party_id)
            async with self.db_sessionmaker() as db:
                await parties.settle(db, self.redis, self.settings, party_id)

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


async def publish_presence(redis: Redis, settings: Settings, party_id: str) -> None:
    online = await party_presence.online(redis, party_id, settings.party_presence_stale_seconds)
    people = []
    for member in online:
        with contextlib.suppress(ValueError):
            people.append(parties.person_id(settings, uuid.UUID(member)))
    channel = parties.channel(party_id)
    await bus.send_transient(
        redis, channel, {"type": "presence", "channel": channel, "online": people}
    )


def _origin_allowed(ws: WebSocket, settings: Settings) -> bool:
    """Browsers send cookies with a WebSocket from any page, so only our own web app's
    origins may open one (cross-site WebSocket hijacking)."""
    origin = ws.headers.get("origin")
    if origin is None:
        return True  # not a browser: carries no ambient cookie
    allowed = set(settings.cors_origins) | {settings.public_web_url}
    return origin.rstrip("/") in {o.rstrip("/") for o in allowed}


def _ip(ws: WebSocket) -> str:
    settings: Settings = ws.app.state.settings
    return edge_client_ip(ws.headers, ws.client.host if ws.client else None, settings)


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
        for channel, sub in list(conn.subs.items()):
            await hub.leave(conn, channel)
            if sub.member is not None:
                with contextlib.suppress(Exception):
                    await _away(redis, settings, sub)
        conn.subs.clear()
        writer.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await writer


async def _away(redis: Redis, settings: Settings, sub: Subscription) -> None:
    """A party member's socket closed: they drop out of the room's presence in a few seconds
    (a reload is back before then), and the host role moves on only after the stale period."""
    assert sub.member is not None
    stale = settings.party_presence_stale_seconds
    await party_presence.touch(redis, sub.title_id, sub.member, time.time() - stale + 5)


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
        sent = message.get("t")
        if isinstance(sent, (int, float)) and not isinstance(sent, bool):
            pong: dict[str, Any] = {"type": "pong", "t": sent, "server": int(time.time() * 1000)}
            # A ping on a channel this connection listens to is answered on that channel, so the
            # page's listener for it (the party clock) hears the answer.
            if isinstance(channel, str) and channel in conn.subs:
                pong["channel"] = channel
            conn.offer(json.dumps(pong))
        else:
            conn.offer('{"type":"pong"}')
        return
    if not isinstance(channel, str):
        return
    if kind == "typing":
        sub = conn.subs.get(channel)
        if sub is not None and sub.party:
            await bus.send_transient(
                ws.app.state.redis,
                channel,
                {
                    "type": "typing",
                    "channel": channel,
                    "by": sub.person,
                    "name": sub.name,
                },
            )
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
    if parsed[0] == "party":
        await _subscribe_party(ws, hub, conn, reader, scope, parsed[1], message)
        return
    if parsed[0] == "group":
        await _subscribe_group(ws, hub, conn, reader, scope, parsed[1], message)
        return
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


async def _subscribe_group(
    ws: WebSocket,
    hub: Hub,
    conn: Connection,
    reader: circles.Reader,
    scope: Scope,
    group_id: str,
    message: dict[str, Any],
) -> None:
    """Group channels (`group:{id}`, D-137) are for members only. After any backfill the
    server sends `subscribed`; then `post` (a message, in full), `changed` (reload: a card,
    poll, debate, vote or reply changed, or a muted person posted) and `post_removed`."""
    settings: Settings = ws.app.state.settings
    redis: Redis = ws.app.state.redis
    channel = community.channel(group_id)
    if reader.user is None or reader.profile is None:
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": "UNAUTHENTICATED"}))
        return
    try:
        async with ws.app.state.db.sessionmaker() as db:
            me = community.me_of(reader.user, reader.profile, scope)
            _group, role = await community.find_group(db, group_id, me)
            community.require_member(role)
            hidden = await community.hidden_people(db, settings, me)
    except AppError as err:
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": err.code}))
        return
    sub = Subscription(
        channel=channel,
        title_id=group_id,
        at=0.0,
        low=False,
        blocked=hidden.blocked,
        group=True,
        muted=hidden.muted,
    )
    conn.subs[channel] = sub
    await hub.join(conn, channel)
    since = message.get("since")
    if isinstance(since, str):
        backfill = await bus.since(redis, channel, since, BACKFILL_LIMIT)
        if backfill.gap:
            conn.offer(json.dumps({"type": "resync", "channel": channel}))
            return
        for event_id, event in backfill.events:
            shown = community.event_for(event, hidden)
            if shown is not None:
                shown["id"] = event_id
                conn.offer(json.dumps(shown, separators=(",", ":"), ensure_ascii=False))
    conn.offer(json.dumps({"type": "subscribed", "channel": channel}))


async def _subscribe_party(
    ws: WebSocket,
    hub: Hub,
    conn: Connection,
    reader: circles.Reader,
    scope: Scope,
    party_id: str,
    message: dict[str, Any],
) -> None:
    settings: Settings = ws.app.state.settings
    redis: Redis = ws.app.state.redis
    channel = parties.channel(party_id)
    if reader.user is None or reader.profile is None:
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": "UNAUTHENTICATED"}))
        return
    try:
        async with ws.app.state.db.sessionmaker() as db:
            me = parties.me_of(reader.user, reader.profile, scope)
            p, role = await parties.find(db, party_id, me)
            if role not in ("host", "member"):
                raise AppError("PARTY_NOT_JOINED", "Accept the invite to join the room.", 403)
            if not parties.is_open(p, parties.now()):
                raise AppError("PARTY_ENDED", "This party has ended.", 409)
            title = await db.get(Title, p.title_id)
            runtime = await parties._runtime_sec(db, p, title) if title else 0.0
            playback = parties.current_playback(p, parties.now(), runtime)
            blocked_users = await circles.blocked_by(db, reader.user.id)
    except AppError as err:
        conn.offer(json.dumps({"type": "error", "channel": channel, "code": err.code}))
        return
    sub = Subscription(
        channel=channel,
        title_id=p.id,
        at=0.0,
        low=message.get("rate") == "low",
        blocked={circles.author_id(settings, b) for b in blocked_users},
        member=str(reader.profile.id),
        person=parties.person_id(settings, reader.profile.id),
        name=reader.profile.name,
    )
    conn.subs[channel] = sub
    await hub.join(conn, channel)
    since = message.get("since")
    if isinstance(since, str):
        backfill = await bus.since(redis, channel, since, BACKFILL_LIMIT)
        if backfill.gap:
            conn.offer(json.dumps({"type": "resync", "channel": channel}))
        else:
            for event_id, event in backfill.events:
                shown = for_viewer(event, 0.0, sub.blocked)
                if shown is not None and shown.get("type") != "sync":
                    shown["id"] = event_id
                    conn.offer(json.dumps(shown, separators=(",", ":"), ensure_ascii=False))
    conn.offer(
        json.dumps(
            {
                "type": "sync",
                "channel": channel,
                "playback": playback.model_dump(),
                "by": "",
                "server_time": playback.updated_at,
            }
        )
    )
    await party_presence.touch(redis, p.id, sub.member or "")
    await publish_presence(redis, settings, p.id)
