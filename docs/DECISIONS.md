# Decisions

Defaults chosen without blocking, per CLAUDE.md rule 14. Each is reversible; the "Revisit" line says how.

## D-001 Monorepo tooling
pnpm workspace for the frontend (`frontend/`), uv for the backend (`backend/`). No Turborepo/Nx: two apps do not need a task graph yet.
Revisit: add Turborepo if more JS packages appear (e.g. a shared `api-client`).

## D-002 Framework versions
Next.js 16.5 (App Router, Turbopack), React 19.3, Tailwind CSS 4 (CSS-first `@theme` mapped to `styles/tokens.css`), Framer Motion 15, Python 3.12, FastAPI 0.168, SQLAlchemy 2 async.
TypeScript is pinned to **6.x**: TypeScript 7 is out, but `typescript-eslint` (used by `eslint-config-next`) refuses to run on it.
Revisit: move to TS 7 when typescript-eslint supports it.

## D-003 Service worker is hand-written (`frontend/public/sw.js`)
`@serwist/next` needs a webpack build; Next 16 builds with Turbopack. A ~150-line worker covers what Increment 1 needs (offline shell, static cache-first, image stale-while-revalidate, network-first pages with offline fallback) with no build coupling. Bump `VERSION` in `sw.js` to invalidate caches.
Revisit: switch to Serwist's Turbopack support if offline downloads (Increment 15) need Workbox modules.

## D-004 `/` redirects to `/home` for now
The spec puts the signed-out marketing home at `/`. Until it exists (marketing pages, Increment 3 with placeholder frames), `/` is a temporary (307) redirect to `/home` in `next.config.ts`.
Revisit: delete the redirect when `app/(marketing)/page.tsx` lands.

## D-005 Route names
- Downloads page: `/offline` (as in the §12 layout). The no-connection fallback page is therefore `/no-connection`.
- Mobile "Watchlist": `/mylist`. Mobile "Profile" and the desktop avatar: `/settings` (profile switching moves to a menu once profiles exist).
- "Discover" nav item: `/discover`. **Ambiguous in the spec** (§4.5 nav lists Discover; §12 has no `discover` route). Assumed: Discover = browse by region/genre/mood + entry to Glow.
Revisit: rename freely; all routes come from `frontend/lib/navigation.ts`.

## D-006 API routers declare their full prefix
FastAPI 0.168 includes routers lazily; the route object in the ASGI scope then lacks the include prefix, which broke metrics labels. Module routers therefore declare `prefix=f"{API_PREFIX}/<module>"` and are included without a prefix (`app/core/api.py`).

## D-007 Initial-JS budget: interim 200 KB gzipped (needs owner decision)
Measured in this repo: a bare Next 16 + React 19 page (no app code) loads **171.9 KB gzipped** (≈150 KB brotli). The spec's "< 150 KB gzipped" cannot be met by any Next.js App Router page. The current shell is 196.7 KB gzipped / 169.9 KB brotli.
Interim rule enforced by `pnpm check:bundle`: ≤ 200 KB gzipped on the first route, lazy chunks (R3F, player, motion features) excluded. Lighthouse budgets (LCP, CLS, TBT) are enforced separately and pass with large margins.
Options for the owner: (a) keep 200 KB gzipped; (b) measure brotli (what CDNs serve) against 150 KB; (c) budget app-owned JS only (framework excluded) at e.g. 50 KB.

## D-008 Readiness and the worker
`/api/v1/health/ready` returns 503 only when Postgres or Redis is down. The Celery worker's heartbeat (written by a beat-scheduled task every 30 s) is reported as `ok | stale | missing` but does not fail readiness, because the API can still serve reads without workers.

## D-009 Downloads icon also on the phone top bar
The spec's mobile bottom nav has no Downloads entry, so downloads would be unreachable on phones. The top bar keeps Search, Notifications and Downloads on every width.

## D-010 Errors
Every error response is `{"error": {code, message, request_id, details?}}`. Unhandled exceptions become `INTERNAL_ERROR` (500) in the request-context middleware so the response still carries `X-Request-ID` and never leaks internals.

## D-011 Motion loading
Framer Motion runs under `<LazyMotion strict>` with `domMax` loaded asynchronously, and `<MotionConfig reducedMotion="user">` so every animation honours the OS setting.

## D-012 Commit identity
Every commit's author and committer is `HenryTech12 <fakorodehenry@gmail.com>` (repo-local git config), with no assistant attribution, per the AUTHORSHIP section of CLAUDE.md (v2.2). `.claude/settings.json` turns attribution off for every session. The first Increment 1 commit was re-authored to this identity.

## D-013 Fonts
`next/font/google` downloads and subsets Inter and Bricolage Grotesque at build time and serves them from our origin; no runtime requests to Google.

## D-014 Celery topology
One direct exchange per queue (`default`, `video_h264`, `video_av1`, `subtitles`, `notifications`). Compose runs two workers: general (`default,notifications`) and video (`video_h264,subtitles,video_av1`, concurrency 1) so encodes never delay notifications.

## D-015 Metrics endpoint
`/metrics` (Prometheus) is served on the API port without auth for scraping. It must not be routed publicly: block it at the ingress/edge in staging and production (see RUNBOOK).

## D-016 Native engine pin: libvlc-all 3.7.8
The newest stable Android libVLC on Maven Central is 3.7.8 (VLC 3.x); 4.0 exists only as `eap` previews. Pin 3.7.8 and use the VLC `3.0.x` branch as the API reference. Every API the native spec needs exists in 3.x (see `docs/LIBVLC_API_AUDIT.md`).
Revisit: move to 4.x once a stable 4.0 AAR is published.

## D-017 Hardware decoding on Android uses MediaCodec, not `--avcodec-hw`
`--avcodec-hw` is a desktop FFmpeg option and is obsolete in VLC 4. Android hardware decoding is the `mediacodec` module, enabled per media with `Media.setHWDecoderEnabled(true, false)` (hardware first, software fallback).

## D-018 Android work starts after the backend can serve it
The native build plan starts after master-spec Phase B step 8 (working playback API), and Android step 1 includes auth and guest mode, which need the backend auth module (Increment 4). Building Android screens earlier would mean mock-only code or stubs, which rule 4 forbids. Default order: continue web Increments 2–8, then Android steps 1–9. Android step 1 also needs the Android SDK, which this cloud environment cannot download yet (dl.google.com is not on the network allowlist).
Revisit: if the owner wants Android in parallel, step 1 can start once the SDK is reachable, with auth deferred to after Increment 4.

## D-019 No Android build is distributed until the libVLC licence finding is resolved
`libvlc-all:3.7.8` statically links GPL components (x264, libdvdnav, libzvbi, libpostproc; see `docs/THIRD_PARTY.md`). Development may use it. Distribution outside the team waits for the owner's and a lawyer's decision. The likely route is an LGPL-only build from unmodified VLC 3.0.x source.
