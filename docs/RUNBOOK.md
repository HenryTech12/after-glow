# Runbook

## Prerequisites

Docker (with Compose v2), Node 20.9+ (22 recommended), pnpm 10 (`corepack enable`), Python 3.12, uv, FFmpeg (video workers; already in the API image).

## Run everything with Docker

```bash
cp .env.example .env
docker compose up --build          # api :8000, web :3000, mailpit :8025, minio console :9001
docker compose --profile rtc up    # also LiveKit (party voice/video)
```

`migrate` applies Alembic migrations before `api` starts; `minio-init` creates the private buckets.

## Run without Docker (fast loop)

Start Postgres 16 and Redis 7 however you like, create databases `afterglow` and `afterglow_test` owned by `afterglow`/`afterglow`, then:

```bash
# backend
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --port 8000
uv run celery -A app.workers.celery_app:celery_app worker -Q default,notifications,video_h264,video_av1,subtitles -c 1
uv run celery -A app.workers.celery_app:celery_app beat

# frontend (from the repo root)
pnpm install
pnpm dev                            # http://localhost:3000
```

## Checks (same as CI)

```bash
# backend (needs Postgres + Redis; TEST_DATABASE_URL / TEST_REDIS_URL override defaults)
cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest -q

# frontend
cd frontend
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
pnpm build && pnpm check:bundle     # first-route JS budget (/home, browse, title, watch)
pnpm e2e                            # Playwright, desktop + Pixel 7, against the production build;
                                    # *.timing.spec.ts run afterwards, one at a time (D-035)
CHROME_PATH=/path/to/chrome pnpm lighthouse   # mobile profile budgets
```

### Sample media (the mock player's stream)

`public/media` and `mocks/data/sample-media.ts` are committed, so nothing is needed to run the app. To regenerate them (after changing the script), FFmpeg with libx264, libsvtav1 and libopus is required, plus Inter in `/usr/share/fonts/opentype/inter` (or set `INTER_DIR`):

```bash
cd frontend && node scripts/make-sample-media.mjs   # about 2 minutes on 4 cores
```

## Health

- Liveness: `GET /api/v1/health/live`
- Readiness: `GET /api/v1/health/ready` (503 when Postgres or Redis is down; `checks.worker` shows the Celery heartbeat)
- Logs: JSON on stdout; search by `request_id` (also returned to clients as `X-Request-ID`).

## Production notes

- Do not expose `/metrics` publicly; restrict it to the scraper's network at the ingress.
- Set `ENVIRONMENT=production` (enables HSTS, hides `/api/v1/docs`), `CORS_ORIGINS`, `SENTRY_DSN`.
- Service worker updates: bump `VERSION` in `frontend/public/sw.js` when caching rules change; `/sw.js` is served `no-store`.
- Rename the product: set `BRAND_NAME` (API) and `NEXT_PUBLIC_BRAND_NAME` (web, build-time) and rebuild.

## Preview deployments (a public URL for every push)

Vercel builds every pushed branch and commit and gives each one its own HTTPS URL, which opens on any phone. Previews run the app on its built-in mock data (D-028), so no backend is needed. Setup is a one-time job in the owner's Vercel account. This repository holds the configuration (`frontend/vercel.json`), but connecting the account can only be done by the owner.

1. Sign in at vercel.com with GitHub. Then **Add New → Project** and import `HenryTech12/after-glow`. Allow the Vercel GitHub app access to that repository.
2. **Root Directory:** `frontend`. Leave "Include files outside the root directory" **on**: the pnpm lockfile is at the repository root. Framework, install and build commands come from `frontend/vercel.json`.
3. **Environment variables** (Settings → Environment Variables):

   | Name                   | Value  | Environments        |
   | ---------------------- | ------ | ------------------- |
   | `NEXT_PUBLIC_API_MODE` | `mock` | Production, Preview |
   | `ENABLE_DEV_GALLERY`   | `1`    | **Preview only**    |

   `/dev/gallery` is never served on a production deployment. `VERCEL_ENV=production` switches it off even if the flag is set there by mistake (D-033). On another host, set `DEPLOY_ENV=production` for the same effect.

4. Deploy. From then on, every push to `claude/new-session-76le22` (or any branch) gets a preview URL. It appears in the Vercel dashboard, and on the commit's GitHub checks once the app is installed. Open it on the phone, for example `https://<preview-url>/dev/gallery`.
5. Previews are protected by Vercel Authentication by default: the phone must be signed in to Vercel, or turn protection off under Settings → Deployment Protection. Previews are HTTPS, so the service worker, install prompt and iOS motion permission all work, unlike the LAN setup below.

## Testing on a phone over your local network

Cloud sessions run in a remote container, so a phone cannot reach them. Run the web app on a computer on the same Wi-Fi as the phone:

```bash
cd frontend
pnpm install
pnpm build                                          # production build: real performance on the phone
ENABLE_DEV_GALLERY=1 pnpm start --hostname 0.0.0.0 --port 3000
```

1. Find the computer's LAN address: `ipconfig getifaddr en0` (macOS), `hostname -I` (Linux), or `ipconfig` (Windows, "IPv4 Address").
2. On the phone, open `http://<that-address>:3000/dev/gallery`. Allow port 3000 through the computer's firewall if the page does not load.
3. What to check:
   - the orb and cinema hall in **WebGL** mode (the gallery shows `css` or `webgl` per scene);
   - poster tilt (touch devices get no hover tilt; use the device-tilt toggle);
   - coverflow swipe;
   - scrolling smoothness;
   - Data Saver and reduced-motion fallbacks.
4. Limits of plain `http://` on a LAN address: it is not a secure context, so the service worker (offline shell, install prompt) does not register. iOS also refuses motion-sensor permission. Android Chrome's device orientation works. To test those features, use an HTTPS tunnel or Chrome remote debugging over USB (`chrome://inspect`, port forwarding 3000 → `localhost:3000`). The phone then sees `localhost`, which counts as secure.
