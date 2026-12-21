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
pnpm build && pnpm check:bundle     # first-route JS budget
pnpm e2e                            # Playwright, desktop + Pixel 7, against the production build
CHROME_PATH=/path/to/chrome pnpm lighthouse   # mobile profile budgets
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
