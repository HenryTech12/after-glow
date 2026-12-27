"""Load test for watch parties (Increment 10, D-080): many small rooms at once.

`--parties` rooms of `--size` people each (default 50 of 6). In each room the host creates the
party, the first two members join with its code and the rest accept an email invite (they are set
to take invites from anyone first); then
everyone holds a party socket for `--duration` seconds while:
- the host sends playback (`PUT /playback`) every `--sync-every` seconds, which every member
  receives as `sync`;
- each member chats every `--chat-every` seconds (`POST /messages`), which the whole room
  receives as `chat`;
- each socket pings on the party channel every 15 s (the clock check of the drift corrector).

It measures, from just before each write to arrival on each socket: chat and sync delivery
(p50/p95/p99/max and the share delivered), pong round trips, HTTP errors by endpoint and
status, and leaks: any chat or sync that reaches a socket of another room (must be 0).

    python infra/loadtest/parties_ws.py --api http://localhost:8000 --title okada-kings \\
        --parties 50 --size 6 --users 'loadparty{n}@example.com' --password 'load-test-pass-1'

Accounts `loadparty0..` (parties x size of them) must exist and be verified with one profile:
`python -m app.cli create-test-user` (not in production). Each virtual user sends its own
X-Forwarded-For address (10.77.party.member), as real people come from their own addresses;
uvicorn honours it only from a trusted proxy (by default 127.0.0.1), so run this on the API's
machine or put the address of the load machine in `--forwarded-allow-ips`. Needs `httpx` and
`websockets`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field

import httpx
import websockets


@dataclass
class Stats:
    chat_sent: dict[str, tuple[str, float]] = field(
        default_factory=dict
    )  # text -> (party, t0)
    sync_sent: dict[tuple[str, float], float] = field(
        default_factory=dict
    )  # (party, pos) -> t0
    chat_lat: list[float] = field(default_factory=list)
    sync_lat: list[float] = field(default_factory=list)
    pong_rtt: list[float] = field(default_factory=list)
    leaks: int = 0
    sockets: int = 0
    socket_failures: int = 0
    closed_early: int = 0
    refused: Counter[str] = field(default_factory=Counter)
    http_errors: Counter[str] = field(default_factory=Counter)
    setup_errors: list[str] = field(default_factory=list)


@dataclass
class Person:
    party: int
    seat: int
    email: str
    client: httpx.AsyncClient
    csrf: str = ""


def ws_url(api: str) -> str:
    return api.replace("https://", "wss://").replace("http://", "ws://") + "/api/v1/ws"


def quantiles(values: list[float]) -> dict[str, float]:
    if len(values) < 2:
        return {"n": len(values)}
    q = statistics.quantiles(sorted(values), n=100)
    return {
        "n": len(values),
        "p50": round(q[49] * 1000, 1),
        "p95": round(q[94] * 1000, 1),
        "p99": round(q[98] * 1000, 1),
        "max": round(max(values) * 1000, 1),
    }


async def call(
    stats: Stats, who: Person, method: str, path: str, label: str, **kw: object
) -> httpx.Response:
    headers = {"x-csrf-token": who.csrf} if method != "GET" else {}
    headers.update(kw.pop("headers", {}) or {})  # type: ignore[arg-type]
    r = await who.client.request(method, path, headers=headers, **kw)  # type: ignore[arg-type]
    if r.status_code >= 400:
        stats.http_errors[f"{label} {r.status_code} {r.text[:60]}"] += 1
    return r


async def sign_in(stats: Stats, who: Person, password: str) -> bool:
    r = await call(
        stats,
        who,
        "POST",
        "/api/v1/auth/login",
        "login",
        json={"email": who.email, "password": password},
    )
    if r.status_code != 200:
        return False
    who.csrf = r.headers["x-csrf-token"]
    if r.json().get("profile") is None:
        profiles = (await who.client.get("/api/v1/profiles")).json()["items"]
        s = await call(
            stats, who, "POST", f"/api/v1/profiles/{profiles[0]['id']}/select", "select"
        )
        if s.status_code != 200:
            return False
        who.csrf = s.headers.get("x-csrf-token", who.csrf)
    if who.seat >= 3:
        # Invitees take invites from anyone here; by default only from people they have
        # watched with (D-080), and these accounts have not met.
        settings = (await who.client.get("/api/v1/me/settings")).json()
        if settings["privacy"]["who_can_invite"] != "everyone":
            settings["privacy"]["who_can_invite"] = "everyone"
            r = await call(
                stats, who, "PUT", "/api/v1/me/settings", "settings", json=settings
            )
            if r.status_code != 200:
                return False
    return True


async def form_party(stats: Stats, room: list[Person], title: str) -> str | None:
    """The host starts it now, invites seats 3.. by email; seats 1-2 join with the code and
    the rest accept. Returns the party id, or None if the room could not be formed."""
    host, members = room[0], room[1:]
    r = await call(
        stats,
        host,
        "POST",
        "/api/v1/parties",
        "create",
        json={"title_id": title, "emails": [m.email for m in members[2:]]},
    )
    if r.status_code != 201:
        stats.setup_errors.append(f"create: {r.status_code} {r.text[:120]}")
        return None
    party = r.json()
    pid, code = party["id"], party.get("code")
    for m in members[:2]:
        j = await call(
            stats,
            m,
            "POST",
            "/api/v1/parties/join",
            "join",
            json={"code": code},
            headers={"idempotency-key": uuid.uuid4().hex},
        )
        if j.status_code != 200:
            stats.setup_errors.append(f"join: {j.status_code} {j.text[:120]}")
    for m in members[2:]:
        a = await call(stats, m, "POST", f"/api/v1/parties/{pid}/accept", "accept")
        if a.status_code != 200:
            stats.setup_errors.append(f"accept: {a.status_code} {a.text[:120]}")
    return str(pid)


async def socket(
    stats: Stats,
    who: Person,
    pid: str,
    all_parties: set[str],
    ready: asyncio.Barrier,
    stop: asyncio.Event,
    origin: str,
    api: str,
) -> None:
    channel = f"party:{pid}"
    cookie = "; ".join(f"{k}={v}" for k, v in who.client.cookies.items())
    try:
        async with websockets.connect(
            ws_url(api),
            origin=origin,  # type: ignore[arg-type]
            additional_headers={
                "cookie": cookie,
                "x-forwarded-for": who.client.headers["x-forwarded-for"],
            },
            open_timeout=60,
            max_queue=None,
        ) as ws:
            await ws.send(json.dumps({"type": "subscribe", "channel": channel}))
            stats.sockets += 1
            await ready.wait()
            next_ping = time.perf_counter() + 15 * (who.seat + 1) / 7
            while not stop.is_set():
                now = time.perf_counter()
                if now >= next_ping:
                    t = int(time.time() * 1000)
                    await ws.send(
                        json.dumps({"type": "ping", "channel": channel, "t": t})
                    )
                    next_ping = now + 15
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                except TimeoutError:
                    continue
                arrived = time.perf_counter()
                msg = json.loads(raw)
                events = (
                    msg.get("events", [msg]) if msg.get("type") == "batch" else [msg]
                )
                for e in events:
                    kind = e.get("type")
                    if kind == "error":
                        stats.refused[str(e.get("code"))] += 1
                    elif kind == "pong" and "t" in e:
                        stats.pong_rtt.append(time.time() - e["t"] / 1000)
                    elif kind == "chat":
                        text = (e.get("message") or e).get("text", "")
                        sent = stats.chat_sent.get(text)
                        if sent is None:
                            continue
                        if sent[0] != pid or e.get("channel", channel) != channel:
                            stats.leaks += 1
                        else:
                            stats.chat_lat.append(arrived - sent[1])
                    elif kind == "sync":
                        if e.get("channel", channel) != channel:
                            stats.leaks += 1
                            continue
                        pos = e.get(
                            "position_sec",
                            (e.get("playback") or {}).get("position_sec"),
                        )
                        t0 = (
                            stats.sync_sent.get((pid, float(pos)))
                            if pos is not None
                            else None
                        )
                        if t0 is not None:
                            stats.sync_lat.append(arrived - t0)
    except websockets.ConnectionClosed as closed:
        stats.closed_early += 1
        if stats.closed_early <= 3:
            print(f"socket {who.email}: closed {closed.rcvd}", file=sys.stderr)
    except Exception as err:  # noqa: BLE001 - a load test counts every failure kind
        stats.socket_failures += 1
        if stats.socket_failures <= 3:
            print(f"socket {who.email}: {type(err).__name__}: {err}", file=sys.stderr)
    _ = all_parties


async def host_loop(
    stats: Stats,
    host: Person,
    pid: str,
    every: float,
    stop: asyncio.Event,
    offset: float,
) -> None:
    await asyncio.sleep(offset)
    pos = 1.0 + offset
    while not stop.is_set():
        pos = round(pos + every, 3)
        stats.sync_sent[(pid, pos)] = time.perf_counter()
        await call(
            stats,
            host,
            "PUT",
            f"/api/v1/parties/{pid}/playback",
            "playback",
            json={"position_sec": pos, "playing": True},
        )
        await asyncio.sleep(every)


async def chat_loop(
    stats: Stats,
    who: Person,
    pid: str,
    every: float,
    stop: asyncio.Event,
    offset: float,
) -> None:
    await asyncio.sleep(offset)
    k = 0
    while not stop.is_set():
        text = f"load p{who.party} s{who.seat} m{k} {uuid.uuid4().hex[:6]}"
        stats.chat_sent[text] = (pid, time.perf_counter())
        r = await call(
            stats,
            who,
            "POST",
            f"/api/v1/parties/{pid}/messages",
            "chat",
            json={"text": text},
        )
        if r.status_code != 201:
            del stats.chat_sent[text]
        k += 1
        await asyncio.sleep(every)


async def run(args: argparse.Namespace) -> int:
    stats = Stats()
    rooms: list[list[Person]] = []
    for p in range(args.parties):
        room = []
        for s in range(args.size):
            n = p * args.size + s
            client = httpx.AsyncClient(
                base_url=args.api,
                headers={
                    "origin": args.origin,
                    "x-forwarded-for": f"10.77.{p}.{s + 1}",
                },
                timeout=30,
            )
            room.append(Person(p, s, args.users.format(n=n), client))
        rooms.append(room)

    t0 = time.perf_counter()
    people = [who for room in rooms for who in room]
    ok = await asyncio.gather(*(sign_in(stats, who, args.password) for who in people))
    signed_in = time.perf_counter() - t0
    if not all(ok):
        print(
            f"{ok.count(False)} sign-ins failed",
            dict(stats.http_errors),
            file=sys.stderr,
        )
        return 1

    t1 = time.perf_counter()
    pids = await asyncio.gather(
        *(form_party(stats, room, args.title) for room in rooms)
    )
    formed = time.perf_counter() - t1
    live = [(room, pid) for room, pid in zip(rooms, pids, strict=True) if pid]
    print(
        f"{len(people)} signed in in {signed_in:.1f} s; {len(live)}/{len(rooms)} parties formed "
        f"in {formed:.1f} s",
        flush=True,
    )
    if not live:
        print(stats.setup_errors[:5], file=sys.stderr)
        return 1

    stop = asyncio.Event()
    members = [(who, pid) for room, pid in live for who in room]
    ready = asyncio.Barrier(len(members) + 1)
    all_parties = {pid for _, pid in live}
    t2 = time.perf_counter()
    sockets = [
        asyncio.create_task(
            socket(stats, who, pid, all_parties, ready, stop, args.origin, args.api)
        )
        for who, pid in members
    ]
    try:
        await asyncio.wait_for(ready.wait(), timeout=120)
    except TimeoutError:
        print(
            f"only {stats.sockets}/{len(members)} sockets subscribed", file=sys.stderr
        )
        stop.set()
        await asyncio.gather(*sockets)
        return 1
    print(
        f"{stats.sockets} sockets open in {time.perf_counter() - t2:.1f} s", flush=True
    )
    await asyncio.sleep(1)

    workers = []
    for i, (room, pid) in enumerate(live):
        workers.append(
            asyncio.create_task(
                host_loop(
                    stats,
                    room[0],
                    pid,
                    args.sync_every,
                    stop,
                    (i / len(live)) * args.sync_every,
                )
            )
        )
        for who in room:
            offset = ((i * args.size + who.seat) / len(members)) * args.chat_every
            workers.append(
                asyncio.create_task(
                    chat_loop(stats, who, pid, args.chat_every, stop, offset)
                )
            )
    await asyncio.sleep(args.duration)
    stop.set()
    await asyncio.gather(*workers)
    await asyncio.sleep(args.drain)
    await asyncio.gather(*sockets)
    for who in people:
        await who.client.aclose()

    room_size = {pid: len(room) for room, pid in live}
    chat_expected = sum(room_size[pid] for pid, _ in stats.chat_sent.values())
    sync_expected = sum(room_size[pid] for pid, _ in stats.sync_sent)
    report = {
        "parties": len(live),
        "people": len(members),
        "sockets": stats.sockets,
        "socket_failures": stats.socket_failures,
        "closed_early": stats.closed_early,
        "refused": dict(stats.refused),
        "duration_s": args.duration,
        "chat_sent": len(stats.chat_sent),
        "chat_delivered": len(stats.chat_lat),
        "chat_delivered_share": round(len(stats.chat_lat) / chat_expected, 4)
        if chat_expected
        else 0,
        "chat_ms": quantiles(stats.chat_lat),
        "sync_sent": len(stats.sync_sent),
        "sync_delivered": len(stats.sync_lat),
        "sync_delivered_share": round(len(stats.sync_lat) / sync_expected, 4)
        if sync_expected
        else 0,
        "sync_ms": quantiles(stats.sync_lat),
        "pong_rtt_ms": quantiles(stats.pong_rtt),
        "leaks_across_parties": stats.leaks,
        "http_errors": dict(stats.http_errors.most_common(8)),
        "setup_errors": stats.setup_errors[:5],
        "setup_s": {"sign_in": round(signed_in, 1), "form_parties": round(formed, 1)},
    }
    print(json.dumps(report, indent=2))
    return 0 if stats.leaks == 0 and stats.socket_failures == 0 else 1


def main() -> int:
    p = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    p.add_argument("--api", default="http://localhost:8000")
    p.add_argument("--origin", default="http://localhost:3100")
    p.add_argument(
        "--title", default="okada-kings", help="a title every account may watch"
    )
    p.add_argument("--parties", type=int, default=50)
    p.add_argument("--size", type=int, default=6)
    p.add_argument("--users", default="loadparty{n}@example.com")
    p.add_argument("--password", required=True)
    p.add_argument("--duration", type=float, default=60.0)
    p.add_argument(
        "--sync-every", type=float, default=3.0, help="host playback updates (s)"
    )
    p.add_argument(
        "--chat-every", type=float, default=6.0, help="each member's chat (s)"
    )
    p.add_argument("--drain", type=float, default=3.0)
    return asyncio.run(run(p.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
