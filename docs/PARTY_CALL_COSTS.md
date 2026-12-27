# Party calls: LiveKit Cloud vs self-hosting (Increment 10, D-081, D-085)

First prepared 2026-12-27; corrected 2026-12-27 with the plan figures the product owner
confirmed. **Decision (D-085): start on LiveKit Cloud's free Build plan.**

The film never goes through the call (D-081). Each person streams the film from our CDN, so
the call carries only voice and small camera tiles. Mic and camera start off, Data Saver is
voice only, and mobile shows at most 4 video tiles.

## LiveKit Cloud plans

| Plan | Per month | Concurrent participants | Connection minutes included | Source |
| --- | --- | --- | --- | --- |
| **Build** | **$0** | **up to 100** | quota to check on the pricing page | Product owner |
| **Ship** | **$50** | **1,000** | **150,000** | Product owner |
| Scale | to check | no stated cap | to check | Not confirmed |

There is also a **LiveKit startup program**. Its credits and terms are to be checked on
livekit.io before applying.

Still unverified, so check them on livekit.io/pricing before going past the free plan:

- Build's included minutes and bandwidth.
- Ship's included bandwidth.
- Overage rates.
- Scale's price.

The pricing page could not be reached from the build environment. Figures we did not get
from the owner are not used for any decision below.

### What counts as a participant

Only people **connected to the call** count. That means someone who opened the call layer in
a party room. Everyone else in the party watches and chats over our own WebSocket, and they
do not count. The call is joined only when a person opens it, not when they enter the party.

- **100 concurrent participants** is about **16 parties of 6 with everyone in the call**, or
  more parties where only some people open it.
- **1,000 concurrent** (Ship) is about 166 such parties.

### Minutes are the second limit

A connection minute is counted for each participant for each minute they are connected,
whether or not anyone talks. For example, at Ship's 150,000 minutes:

| Calls (6 people, all in the call) | Minutes each | Minutes used | Share of Ship's 150,000 |
| --- | --- | --- | --- |
| 1 film-length call | 120 | 720 | 0.5 % |
| 10 calls a day for 30 days | 120 | 216,000 | over the allowance |
| 100 concurrent, 4 h a day for 30 days | — | 720,000 | about 4.8 × the allowance |

The 100-concurrent row is 100 people × 240 minutes × 30 days. So:

- **Build (free)** fits development, the closed beta and early launch traffic.
- **Ship** fits steady small-scale traffic: about 7 full film-length calls of 6 a day fit in
  150,000 minutes.
- A busy evening peak every day goes past Ship's minutes. Then overage, Scale or
  self-hosting are the options, priced from the real pricing page at that time.

## Self-hosting (LiveKit open source, same API, same code)

You run `livekit-server` on VMs. You also need:

- Redis for more than one node (we already run Redis).
- A domain and a TLS certificate.
- The embedded TURN on TLS/443, for networks that block UDP.
- UDP ports 50000–60000 open (or a single UDP port with a muxer), and TCP 7881.

Hosting prices below are rough list-price ranges, to be checked.

| Load | Servers (estimate) | Budget EU host (traffic mostly included) | AWS af-south-1 (Cape Town), egress about $0.15/GB |
| --- | --- | --- | --- |
| 100 concurrent | 1 × 8 vCPU + 1 standby | about $100–150 a month | about $250 VMs + $200 egress ≈ $450 |
| 1,000 concurrent | 2 × 8–16 vCPU + 1 standby | about $250–400 a month | about $600 VMs + $2,000 egress ≈ $2,600 |

The server counts are estimates from the shape of a party. A party of 6 with 4 tiles forwards
about 54 tracks, so 1,000 people with video is about 9,000 forwarded tracks. Size the servers
with LiveKit's load tester (`lk load-test`) before launch.

An EU host is roughly 100–150 ms from Lagos, which is fine for voice. A host in or near
Nigeria is better for latency but costs more for bandwidth.

The cost to plan for is people. Self-hosting needs monitoring, upgrades, TURN certificates,
an on-call rota and capacity planning, plausibly a few engineer-days a month.

Bandwidth assumptions per participant, downstream:

| Participant | Rate | Data |
| --- | --- | --- |
| Voice only | about 64 kbit/s (muted mics send nothing) | about 0.03 GB/h |
| With video (4 low-layer tiles plus voice) | about 0.66 Mbit/s | about 0.30 GB/h |

## Plan (D-085)

1. **Now (development, closed beta, early launch):** use **LiveKit Cloud Build (free)**: one
   project, up to 100 people in calls at once. Local development and CI keep the Docker image
   (`livekit/livekit-server --dev`).
2. **Apply to the LiveKit startup program** once the company details are ready.
3. **Move to Ship ($50 a month)** when either of these happens:
   - calls regularly come near 100 concurrent participants;
   - the free plan's minutes run out (watch the LiveKit Cloud dashboard).
4. **Past Ship's 1,000 concurrent or 150,000 minutes:** compare overage or Scale, at real
   prices from the pricing page, with self-hosting on a budget host.

Switching between Cloud and self-hosted is configuration only: `LIVEKIT_URL`,
`LIVEKIT_API_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. The code does not change.

## What keeps usage down (built in)

- The call is joined only when the person opens it, not when they enter the party.
- Mic and camera start off.
- Data Saver is voice only.
- Simulcast plus adaptive stream: tiles get the small layer, and hidden tiles get nothing.
- At most 4 video tiles on mobile. Camera slots are capped on the server
  (`PARTY_VIDEO_SLOTS`).
- Party size is capped (`PARTY_MAX_MEMBERS`).
- No recording, no egress, no agents.
- Leaving the room disconnects the call.
