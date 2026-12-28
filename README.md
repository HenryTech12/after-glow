# Afterglow

*Watch it. Feel it. Together.* A cinematic streaming, discovery and social platform: responsive web app + installable PWA, FastAPI backend. "Afterglow" is a working name, set by `BRAND_NAME` / `NEXT_PUBLIC_BRAND_NAME`.

- Build brief: [`CLAUDE.md`](CLAUDE.md)
- Progress: [`docs/STATUS.md`](docs/STATUS.md) · Decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md)
- Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · API: [`docs/API.md`](docs/API.md) · Runbook: [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- Going online: [`docs/DEPLOY_CHECKLIST.md`](docs/DEPLOY_CHECKLIST.md) (step by step) · Hosting and costs: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)
- Native Android (libVLC): [`docs/NATIVE_LIBVLC.md`](docs/NATIVE_LIBVLC.md) · API audit: [`docs/LIBVLC_API_AUDIT.md`](docs/LIBVLC_API_AUDIT.md) · Licences: [`docs/THIRD_PARTY.md`](docs/THIRD_PARTY.md)

## Quick start
```bash
cp .env.example .env
docker compose up --build
# web http://localhost:3000 · api http://localhost:8000/api/v1/health/ready · mail http://localhost:8025
```

Without Docker, see [`docs/RUNBOOK.md`](docs/RUNBOOK.md).

## Layout
```
backend/   FastAPI modular monolith, Celery workers, Alembic
frontend/  Next.js App Router, Tailwind tokens, Framer Motion, PWA
docs/      status, decisions, architecture, API, runbook
infra/     local infrastructure scripts
```
