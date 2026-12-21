# Architecture

## Shape
A **modular monolith**: one FastAPI service (`backend/app`) with one module per domain under `app/modules/`, Celery workers sharing the same code, and a Next.js web app / PWA (`frontend/`). No microservices.

```
browser / PWA ──HTTPS──> Next.js (SSR, static, images) ──> FastAPI /api/v1 ──> Postgres 16
     │                                                        │         └──> Redis (cache, rate limits, pub/sub, Celery broker)
     │                                                        └── Celery workers (default, notifications, video_h264, video_av1, subtitles)
     ├── upload: presigned multipart ──────────────────────────────> private object storage (MinIO / S3 / R2)
     └── playback: signed short-lived URLs ──> CDN ──> HLS segments (never through FastAPI)
```

Video never flows through FastAPI: the API only authorizes and signs.

## Backend (`backend/app`)
| Path | Purpose |
| --- | --- |
| `main.py` | `create_app(settings)` factory: lifespan (DB engine, Redis), middleware, error handlers, routers, `/metrics` |
| `core/config.py` | `Settings` from environment (pydantic-settings); brand name lives here |
| `core/api.py` | `API_PREFIX = "/api/v1"`; routers declare full prefixes (DECISIONS D-006) |
| `core/db.py` | Async engine, session factory, `Base` with naming conventions for Alembic |
| `core/redis.py` | Async Redis client with timeouts |
| `core/middleware.py` | Pure ASGI: request id, JSON access log, Prometheus metrics, security headers, last-resort 500 envelope |
| `core/errors.py` | `AppError(code, message, status)` and the error envelope |
| `core/logging.py` | JSON log formatter carrying `request_id` |
| `modules/health` | `/api/v1/health/live`, `/api/v1/health/ready` |
| `workers/` | Celery app, queues, beat schedule, tasks (`system.heartbeat`) |
| `alembic/` | Migrations (async env). Baseline enables `pg_trgm`, `unaccent`, `citext` |

Planned module list (one folder each, added as their increments land): auth, users, profiles, guests, catalogue, search, collections, series, media, uploads, video_processing, subtitles, licensing, playback, circles, reactions, parties, party_chat, groups, debates, polls, reviews, social, notifications, email, glow, clips, downloads, food_ordering, subscriptions, payments, admin, moderation, audit. External vendors sit behind `app/integrations/*`.

## Frontend (`frontend/`)
| Path | Purpose |
| --- | --- |
| `styles/tokens.css` | Design tokens (colour, type, motion, depth, layers). Mapped into Tailwind via `@theme inline` in `app/globals.css` |
| `lib/brand.ts` | Brand name (`NEXT_PUBLIC_BRAND_NAME`), tagline, theme colour |
| `lib/navigation.ts` | Every nav destination, desktop and mobile |
| `app/layout.tsx` | Fonts, metadata, providers, skip link, offline banner, SW registration |
| `app/(app)/layout.tsx` | App shell: `TopNav` + `<main>` + `BottomNav` |
| `app/manifest.ts` | PWA manifest (served at `/manifest.webmanifest`) |
| `public/sw.js` | Service worker (DECISIONS D-003) |
| `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `components/ui/SectionErrorBoundary.tsx` | Route, root and per-section error handling |
| `components/ui/` | Skeletons, empty/error states, icons, wordmark, offline banner |
| `scripts/check-bundle.mjs` | First-route JS budget check |
| `lib/art/` | Procedural poster generator: palettes, seeded RNG, layered SVG renderer, URLs, sample titles. Plain TS with `.ts` import specifiers so Node can run it directly (D-024) |
| `scripts/export-art.mjs` | Writes layered SVGs and AVIF/WebP 1x/2x/3x to `public/art/<slug>/` before `dev` and `build` (D-022); output is git-ignored |
| `components/art/ArtImage.tsx` | `<picture>` for pre-encoded art with a palette-gradient fallback (D-020) |
| `components/3d/` | `Poster3D`, `HeroStage`, `Top10Coverflow`, `RankNumeral`, `Orb` / `LazyOrb` / `OrbGL`, `CinemaHall` / `CinemaHallGL`, `PartyTicket`, `DetailModal` |
| `lib/hooks/useMotionPolicy.ts` | One decision for motion and data: OS reduced motion, user setting, Data Saver (setting or browser hint), pointer type, WebGL capability |
| `lib/hooks/useTilt.ts`, `useVisibility.ts`, `useMediaQuery.ts`, `useBrokenImage.ts` | Tilt springs, on-screen / tab-visible checks, media queries, pre-hydration broken-image detection |
| `lib/capabilities.ts` | Pure WebGL gate and network Data Saver hint |
| `lib/store/preferences.ts` | Zustand store (persisted, validated): data mode, reduce motion, device tilt |
| `app/(app)/dev/gallery/` | Dev-only component gallery (D-021) |

Route groups to come (§12): `(marketing)`, `(auth)`, `(app)`, `@modal/(.)title/[id]`, `studio/`.

## Rendering and performance
- Server Components by default; client components only for interaction (nav state, scroll, connectivity).
- Motion features load lazily (`LazyMotion`); the WebGL scenes (`OrbGL`, `CinemaHallGL`) load via `next/dynamic` (`ssr: false`) only when `useWebGLCapable()` allows and the caller asks; the player will do the same.
- 3D rules (spec 5.5): only `transform` and `opacity` animate; looping animations stop off-screen and in hidden tabs; one canvas per page; `dpr` [1, 1.5]; `frameloop` `never` while off-screen. Text and controls are never on a transformed plane except the poster title treatment, which the spec places on the floating layer.
- Data Saver implies reduced motion: no tilt, particles, rotation or WebGL, and art drops to a single smallest raster.
- Service worker: network-first pages with offline fallback, cache-first hashed static assets, capped image cache.

## Observability
JSON logs (stdout) with `request_id` on every line; `X-Request-ID` echoed to clients; Prometheus counters/histograms labelled by route template; Sentry enabled when `SENTRY_DSN` is set.
