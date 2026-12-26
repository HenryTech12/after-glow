"""Load test for Movie Circles realtime delivery (Increment 9, D-077).

N viewers (guests, as most viewers are) hold a WebSocket to one title's circle while signed-in
posters comment at a steady rate. For every comment, each viewer records when it arrived; the
latency is from just before the poster's POST to arrival, so it covers the API write, the Redis
Stream + pub/sub publish and the fan-out to every socket. Prints p50/p95/p99/max, deliveries
and connection failures.

    python infra/loadtest/circles_ws.py --api http://localhost:8000 --title ttl_0f4eju7 \\
        --viewers 1000 --messages 120 --rate 2 --posters loadposter{n}@example.com \\
        --poster-count 20 --password 'load-test-pass-1'

Posters must exist, be verified and have one profile: `python -m app.cli create-test-user`
(not in production). Run the client on a different machine from the API for production-like
numbers; on one machine both share the CPU. Needs `httpx` and `websockets`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import sys
import time
from dataclasses import dataclass, field

import httpx
import websockets

WORDS = [
    "amber",
    "bold",
    "calm",
    "dusk",
    "ember",
    "fable",
    "gold",
    "harbour",
    "island",
    "jungle",
    "kettle",
    "lagoon",
    "meadow",
    "nectar",
    "orchard",
    "pebble",
    "quartz",
    "river",
    "saffron",
    "timber",
    "umber",
    "valley",
    "willow",
    "yarrow",
    "zenith",
    "breeze",
    "candle",
    "drum",
    "feather",
    "glow",
    "honey",
    "ivory",
    "jasmine",
    "lantern",
    "marble",
    "north",
    "olive",
    "pepper",
    "quiet",
    "ripple",
    "silver",
    "thunder",
    "velvet",
    "whisper",
    ").split(",
]


@dataclass
class Stats:
    sent: dict[str, float] = field(default_factory=dict)  # text -> time before POST
    latencies: list[float] = field(default_factory=list)
    received: int = 0
    unknown: int = 0
    connected: int = 0
    failed: int = 0
    closed_early: int = 0
    post_errors: list[str] = field(default_factory=list)


def ws_url(api: str) -> str:
    return api.replace("https://", "wss://").replace("http://", "ws://") + "/api/v1/ws"


async def viewer(
    i: int, args: argparse.Namespace, stats: Stats, ready: asyncio.Event, stop: asyncio.Event
) -> None:
    try:
        async with websockets.connect(
            ws_url(args.api), origin=args.origin, open_timeout=60, max_queue=None
        ) as ws:
            await ws.send(
                json.dumps({"type": "subscribe", "channel": f"circle:{args.title}", "at": args.at})
            )
            stats.connected += 1
            if stats.connected + stats.failed == args.viewers:
                ready.set()
            while not stop.is_set():
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=1)
                except TimeoutError:
                    continue
                now = time.perf_counter()
                msg = json.loads(raw)
                events = msg.get("events", [msg]) if msg.get("type") == "batch" else [msg]
                for event in events:
                    if event.get("type") != "comment":
                        continue
                    t0 = stats.sent.get(event["comment"]["text"])
                    if t0 is None:
                        stats.unknown += 1
                        continue
                    stats.received += 1
                    stats.latencies.append(now - t0)
    except websockets.ConnectionClosed:
        stats.closed_early += 1
    except Exception as err:  # a load test counts every failure kind
        stats.failed += 1
        if stats.failed <= 3:
            print(f"viewer {i}: {type(err).__name__}: {err}", file=sys.stderr)
        if stats.connected + stats.failed == args.viewers:
            ready.set()


async def sign_in(client: httpx.AsyncClient, email: str, password: str) -> str:
    r = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    r.raise_for_status()
    csrf = r.headers["x-csrf-token"]
    if r.json().get("profile") is None:
        profiles = (await client.get("/api/v1/profiles")).json()["items"]
        s = await client.post(
            f"/api/v1/profiles/{profiles[0]['id']}/select", headers={"x-csrf-token": csrf}
        )
        s.raise_for_status()
        csrf = s.headers.get("x-csrf-token", csrf)
    settings = (await client.get("/api/v1/me/settings")).json()
    settings["privacy"]["circle_mode"] = "public"
    (await client.put("/api/v1/me/settings", json=settings, headers={"x-csrf-token": csrf}))
    return csrf


async def run(args: argparse.Namespace) -> int:
    stats = Stats()
    ready, stop = asyncio.Event(), asyncio.Event()
    posters: list[tuple[httpx.AsyncClient, str]] = []
    for n in range(args.poster_count):
        client = httpx.AsyncClient(base_url=args.api, headers={"origin": args.origin}, timeout=30)
        posters.append((client, await sign_in(client, args.posters.format(n=n), args.password)))

    started = time.perf_counter()
    tasks = []
    for i in range(args.viewers):
        tasks.append(asyncio.create_task(viewer(i, args, stats, ready, stop)))
        if i % 50 == 49:
            await asyncio.sleep(0.05)  # ramp: 1,000 sockets in about a second
    await asyncio.wait_for(ready.wait(), timeout=120)
    print(
        f"{stats.connected} viewers connected ({stats.failed} failed) in "
        f"{time.perf_counter() - started:.1f} s",
        flush=True,
    )
    await asyncio.sleep(1)

    rng = random.Random(args.seed if args.seed is not None else time.time_ns())  # noqa: S311 - test texts, not secrets
    interval = 1 / args.rate
    next_at = time.perf_counter()
    for k in range(args.messages):
        client, csrf = posters[k % len(posters)]
        text = "load " + " ".join(rng.sample(WORDS, 4))
        stats.sent[text] = time.perf_counter()
        r = await client.post(
            f"/api/v1/circles/{args.title}/comments",
            json={"text": text, "movie_time_sec": args.at - 30},
            headers={"x-csrf-token": csrf},
        )
        if r.status_code != 201:
            stats.post_errors.append(f"{r.status_code} {r.text[:120]}")
            del stats.sent[text]
        next_at += interval
        await asyncio.sleep(max(0.0, next_at - time.perf_counter()))
    await asyncio.sleep(args.drain)
    stop.set()
    await asyncio.gather(*tasks)
    for client, _ in posters:
        await client.aclose()

    expected = len(stats.sent) * stats.connected
    lat = sorted(stats.latencies)
    if not lat:
        print("no deliveries", stats.post_errors[:3])
        return 1
    q = statistics.quantiles(lat, n=100)
    print(
        json.dumps(
            {
                "viewers": stats.connected,
                "viewer_failures": stats.failed,
                "closed_early": stats.closed_early,
                "comments_posted": len(stats.sent),
                "post_errors": len(stats.post_errors),
                "deliveries": stats.received,
                "deliveries_expected": expected,
                "delivered_share": round(stats.received / expected, 4) if expected else 0,
                "latency_ms": {
                    "p50": round(q[49] * 1000, 1),
                    "p95": round(q[94] * 1000, 1),
                    "p99": round(q[98] * 1000, 1),
                    "max": round(lat[-1] * 1000, 1),
                },
            },
            indent=2,
        )
    )
    for e in stats.post_errors[:3]:
        print("post error:", e, file=sys.stderr)
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--api", default="http://localhost:8000")
    p.add_argument("--origin", default="http://localhost:3000")
    p.add_argument("--title", required=True)
    p.add_argument("--viewers", type=int, default=1000)
    p.add_argument("--messages", type=int, default=120)
    p.add_argument("--rate", type=float, default=2.0, help="comments per second")
    p.add_argument("--at", type=int, default=600, help="the viewers' film position (s)")
    p.add_argument("--posters", default="loadposter{n}@example.com")
    p.add_argument("--poster-count", type=int, default=20)
    p.add_argument("--password", required=True)
    p.add_argument("--drain", type=float, default=5.0, help="seconds to wait after the last")
    p.add_argument("--seed", type=int, default=None, help="default: the clock (texts must be new)")
    return asyncio.run(run(p.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
