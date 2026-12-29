# Deployment: where each part runs, and what it costs

How Afterglow is hosted for staging and production (D-097), why, and the monthly bill at
demo scale (about 50 users) and at early launch (about 1,000 users). The step-by-step setup
is in [DEPLOY_CHECKLIST.md](DEPLOY_CHECKLIST.md); day-to-day operations are in
[RUNBOOK.md](RUNBOOK.md).

Prices were checked in December 2026, in each provider's own currency. Hetzner raised its
prices in June 2026; the new prices are used here. Prices change: check each provider's
pricing page before you pay.

## The parts, and where each runs

| Part | Runs on | Why this one |
| --- | --- | --- |
| Web app (Next.js) | **Vercel**, two projects (staging, production) | Built for Next.js, with server rendering at the edge and no servers to look after. The build fails if a setting is missing or any mock code is left (D-093). |
| API, workers, beat, encode workers, Redis | **One Hetzner Cloud server**, Docker Compose, staging and production side by side | Cheapest reliable CPU by far. The encoders need Docker for their sandbox (D-070), which rules out most platforms. Celery needs a broker that never drops a message (below). |
| Postgres | **Neon**, a project for production with a branch for staging | Managed, with point-in-time restore, and it sleeps when idle. Our own daily backup sits on top (D-098). |
| Video and uploads | **Cloudflare R2** | No egress fees: viewers' video costs nothing to send. |
| Media edge (signed playback) | **Cloudflare Worker** in front of R2 | Checks each request's token next to the viewer. The API never serves video. |
| API's public address | **Cloudflare Tunnel** to the server | The server opens no web port; Cloudflare sits in front of the API (TLS, DDoS protection, visitor country). |
| Party calls | **LiveKit Cloud** | Managed SFU. The free Build plan first (D-085). |
| Email | **Brevo** | 300 emails a day free (D-063). |
| Human check | **Cloudflare Turnstile** | Free. |
| Error tracking | **Sentry** (Developer plan) | Free for about 5,000 errors a month; one project for web, one for the API. |
| Uptime | **UptimeRobot** (free: 50 monitors every 5 minutes, commercial use allowed) and **Healthchecks.io** (free) for the daily backup's heartbeat | UptimeRobot's free plan has no heartbeat monitors. |
| Deploys, rollbacks, backups | **GitHub Actions** with GitHub environments | Secrets stay in each platform's store. Production needs your approval in GitHub. |
| Domain and DNS | **Cloudflare** (Registrar at cost, DNS) | One account for DNS, Tunnel, Worker, R2 and Turnstile. |

Addresses (staging uses flat names: Cloudflare's free certificate covers one level of
subdomain, so `api.staging.<domain>` would have none):

| | Production | Staging |
| --- | --- | --- |
| Web | `<domain>` (and `www.` redirects) | `staging.<domain>` |
| API | `api.<domain>` | `api-staging.<domain>` |
| Media | `media.<domain>` | `media-staging.<domain>` |

### Why not the alternatives

- **Upstash Redis** (free: 256 MB, 500,000 commands a month). Celery polls its broker all
  the time, so idle workers alone use up that allowance in days. It also evicts keys under
  memory pressure. A lost key is a lost email or encode job. Our Redis on the server runs
  with `noeviction` and an append-only file, so it survives a restart.
- **Render or Fly for the API and workers.** Render's Starter is $7 a month per service, for
  0.5 CPU. API, worker, beat and five encode queues would be eight services: over $56 for
  less CPU than one €9 Hetzner server. Fly is about $6.70 a month per 1 GB machine and is
  priced the same way. Neither runs our encode sandbox, which needs a Docker daemon.
- **Vercel Hobby for production.** Hobby is for non-commercial use only. A streaming service
  with real users is commercial: move to Pro ($20 a month per seat) before launch. Hobby
  also rolls back only to the previous production deployment; Pro can go back further.
- **Neon's pooled address.** The API uses prepared statements, which a transaction pooler
  breaks. The settings check refuses a `-pooler` address.

## Monthly cost

### Demo: about 50 users, a few films, staging and production on one server

| Item | Plan | Monthly |
| --- | --- | --- |
| Vercel | Hobby, for a private demo only (see above) | $0 |
| Hetzner | CX33: 4 vCPU, 8 GB, 80 GB disk, + IPv4 | about €9 |
| Neon | Free (100 compute-hours a month per project, scale to zero) | $0 |
| Cloudflare R2 | Free tier: 10 GB stored, 1 million writes and 10 million reads a month | $0 |
| Cloudflare Worker | Free: 100,000 requests a day | $0 |
| LiveKit Cloud | Build | $0 |
| Brevo | Free: 300 emails a day | $0 |
| Turnstile, Sentry, UptimeRobot, Healthchecks.io | Free plans | $0 |
| GitHub Actions | Free minutes (2,000 a month on a private repository; a full CI run uses about 40 to 60) | $0 |
| Domain | `.com` at Cloudflare Registrar, about $10.50 a year | about $1 |
| **Total** | | **about $11 a month** (about $31 with Vercel Pro) |

Limits at this size:
- Encoding on 4 vCPU is slow: a 2-hour film takes several hours to reach 720p. It is
  watchable as soon as its first rungs are ready (D-071).
- 10 GB of R2 holds about 2 to 4 films with the full H.264 and AV1 ladders.
- Each film plays as a few hundred segment requests, so 100,000 Worker requests a day is
  enough for a demo but not for real viewing.

### Early launch: about 1,000 users

| Item | Plan | Monthly |
| --- | --- | --- |
| Vercel | Pro, one seat ($20 of usage included) | $20 |
| Hetzner, production | CX43: 8 vCPU, 16 GB, + IPv4 (API, workers, Redis, encoders) | about €16.50 |
| Hetzner, staging | CX23: 2 vCPU, 4 GB, + IPv4 (staging alone; encode with `H264_CONCURRENCY=1`) | about €6 |
| Neon | Launch, usage-based: about 250 compute-hours at $0.106, and a few GB at $0.35/GB | about $25–35 |
| Cloudflare R2 | about 400 GB (100 films, full ladders) at $0.015/GB, plus reads | about $8–10 |
| Cloudflare Workers | Paid: $5 including 10 million requests, then $0.30 a million | $5–8 |
| LiveKit Cloud | Build while it fits; Ship ($50) once calls are a daily habit (PARTY_CALL_COSTS.md) | $0–50 |
| Brevo | Free while under 300 a day; otherwise a paid plan (check brevo.com/pricing) | $0–25 |
| Groq (Glow) | Free tier while within its limits | $0 |
| Sentry, UptimeRobot, Healthchecks.io, Turnstile | Free plans | $0 |
| Domain | | about $1 |
| **Total** | | **about $85–170 a month** |

The range is mostly LiveKit and Brevo. Both start free and become paid only when people use
calls and email a lot. Video delivery stays cheap because R2 charges nothing for egress.

### If Hetzner will not verify the account

Hetzner sometimes refuses new accounts, or asks for an ID check that fails, often for
sign-ups from outside Europe. The server must be a whole virtual machine where we run our own
Docker daemon: the encode sandbox starts sibling containers with no network (D-070), which
container platforms (Render, Fly, Railway) do not allow. These fit, closest first. Prices are
from December 2026 listings, before tax, so check them at checkout:

| Provider | Plan | Size | About |
| --- | --- | --- | --- |
| OVHcloud | VPS-3 | 6 vCores, 12 GB, 100 GB NVMe | $14.50 a month ($12.32 on a 12-month term) |
| OVHcloud | VPS-2 (demo only) | 4 vCores, 8 GB, 75 GB NVMe | $10 a month |
| Vultr | Regular Performance | 4 vCPU, 8 GB, 160 GB | $40 a month |
| DigitalOcean | Basic Droplet | 4 vCPU, 8 GiB, 160 GB | $48 a month |

**OVHcloud VPS-3** is the pick: the same Ubuntu and Docker steps, more cores than the CX33 for
a similar price, and data centres in Europe near Neon's Frankfurt region. Its vCores are shared,
so an encode can take somewhat longer than on Hetzner. If OVHcloud also refuses, **Vultr**
accepts PayPal and has a Johannesburg region; it costs about four times as much. The
checklist is the same on every provider except step 5's firewall. Where the provider has no
cloud firewall, use the server's own (`ufw default deny incoming && ufw allow from <your IP>
to any port 22 && ufw enable`, then `ufw delete allow from <your IP> to any port 22` at step
6). Docker publishes no ports in our setup, so ufw's known gap with Docker does not apply.

### When to grow

| Sign | Do this |
| --- | --- |
| Encodes queue for hours | Add a second server running only the encode workers (same image and compose file; enable only the `worker-h264*` and `worker-av1` services) |
| API p95 above 200 ms with CPU above 70% | Larger server, or `API_PROCESSES=4` |
| Neon compute always awake and slow | Raise its compute size; keep the direct (not pooled) address |
| Worker requests near 10 million | Expected: the paid plan bills $0.30 per extra million |
| Sentry's 5,000 errors used up | Fix the noisiest error first; upgrade only if real errors are being dropped |

## How a release works

1. CI passes on `main`.
2. The Deploy workflow starts for **staging** on its own. For **production** you run it by
   hand (Actions → Deploy → Run workflow → production), and GitHub asks a reviewer (you) to
   approve it.
3. `deploy/check_env.py` checks every server setting before anything changes. It writes the
   server's env files only from the names in `deploy/env-manifest.json`.
4. On the server, `deploy/release.sh` builds the image for that commit, runs the
   migrations, starts the API, waits until it is healthy, then switches the workers.
5. The media edge Worker and the web app are deployed.
6. `deploy/smoke.sh` checks all three parts: the web CSP and HSTS, no mock code, the API's
   database, Redis and workers, and the media edge refusing a bad token.

Rollback is one command: `gh workflow run rollback.yml -f environment=production` (RUNBOOK →
"Roll back").
