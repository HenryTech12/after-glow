# Party calls: LiveKit Cloud vs self-hosting (Increment 10, D-081)

Prepared 2026-12-27. **The LiveKit Cloud prices below are not verified.** The official
pricing page (livekit.io/pricing) could not be reached from the build environment, so the
figures come from third-party write-ups ([Fora Soft, 2026](https://www.forasoft.com/blog/article/livekit-vs-agora-cost-analysis),
[TRTC, 2026](https://trtc.io/blog/details/livekit-pricing-2026)). Check them on the pricing
page before deciding. Self-hosting prices are rough list-price ranges, also to be checked.

The movie never goes through the call (D-081). Each person streams the film from our CDN, so
the call carries only voice and small camera tiles. Mic and camera start off. Data Saver is
voice only, and mobile shows at most 4 video tiles.

## Assumptions

| Item | Value |
| --- | --- |
| "Concurrent party users" | People in a call at the same moment, at the evening peak |
| Usage pattern | That peak held 4 hours a day, 30 days (a 24/7 ceiling is ×6) |
| Party size | 6 |
| Voice-only participant, downstream | ~64 kbit/s on average (one or two people talking; muted mics send nothing) ≈ **0.03 GB/h** |
| Video participant, downstream | 4 tiles on the low simulcast layer (~150 kbit/s each) + voice ≈ 0.66 Mbit/s ≈ **0.30 GB/h** |
| Mix | 30 % of participants with video tiles ≈ **0.11 GB/h** each on average |

At 100 concurrent users that is 12,000 participant-hours a month (720,000 minutes). At
1,000 concurrent users it is 120,000 participant-hours (7.2 M minutes).

## LiveKit Cloud (unverified third-party figures)

| Plan | Per month | Included | Overage |
| --- | --- | --- | --- |
| Build | $0 | 5,000 participant-min, 50 GB, 100 concurrent | — |
| Ship | $50 | 150,000 min, 250 GB, 1,000 concurrent | $0.0005/min, $0.12/GB |
| Scale | $500 | 1.5 M min, 3 TB, no concurrency cap | $0.0004/min, $0.10/GB |

| Load (4 h/day peak) | Voice only | 30 % video (expected) | All video |
| --- | --- | --- | --- |
| **100 concurrent**, Ship | ~$347 | **~$463** | ~$737 |
| **100 concurrent**, Scale | $500 | $500 | ~$560 |
| **1,000 concurrent**, Scale | ~$2,830 | **~$3,800** | ~$6,080 |

At 1,000 concurrent users, Ship's 1,000-connection cap leaves no headroom, so Scale is the
realistic plan. Participant minutes are most of the bill, not bandwidth: a minute is billed
whether or not anyone talks. So the room is joined only when someone opens the call layer,
not when they enter the party (see "What keeps the bill down").

## Self-hosting (LiveKit open source, same API, same code)

You run `livekit-server` on VMs. You need Redis for more than one node (we already run Redis),
a domain and TLS certificate, and the embedded TURN on TLS/443 for networks that block UDP.
Open UDP 50000–60000 (or a single UDP port with a muxer) and TCP 7881.

| Load | Servers (estimate) | Budget EU host (Hetzner-class, traffic mostly included) | AWS af-south-1 (Cape Town), egress ~$0.15/GB |
| --- | --- | --- | --- |
| 100 concurrent | 1 × 8 vCPU + 1 standby | ~$100–$150 / month | ~$250 VMs + ~$200 egress ≈ **$450** |
| 1,000 concurrent | 2 × 8–16 vCPU + 1 standby | ~$250–$400 / month | ~$600 VMs + ~$2,000 egress ≈ **$2,600** |

Server counts are estimates from party shape (a party of 6 with 4 tiles forwards about 54
tracks; 1,000 users is about 9,000 forwarded tracks in the all-video case). Size them with
LiveKit's load tester (`lk load-test`) before launch. An EU host is roughly 100–150 ms from
Lagos, which is fine for voice. A host in or near Nigeria is better for latency but costs
more for bandwidth.

The hidden cost is people. Self-hosting needs monitoring, upgrades, TURN certificates, an
on-call rota and capacity planning: plausibly a few days a month of an engineer's time, which
at 100 users costs more than the Cloud bill.

## Recommendation

1. **Development and closed beta:** a LiveKit Cloud Build project (free), or the local Docker
   image.
2. **Launch:** LiveKit Cloud Ship. Revisit when the bill passes about $500 a month for two
   months running.
3. **About 1,000 concurrent users and up:** self-host on a budget host with traffic included,
   keeping LiveKit Cloud as the failover. Switching is configuration only (`LIVEKIT_URL`,
   `LIVEKIT_API_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`). The code does not change.

## What keeps the bill down (built in)

- The call is joined only when the person opens it, not when they enter the party.
- Mic and camera start off.
- Data Saver is voice only.
- Simulcast plus adaptive stream: tiles get the small layer, and hidden tiles get nothing.
- At most 4 video tiles on mobile, and camera slots are capped on the server
  (`PARTY_VIDEO_SLOTS`).
- Party size is capped (`PARTY_MAX_MEMBERS`).
- No recording, no egress, no agents.
