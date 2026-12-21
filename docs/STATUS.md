# Status

Legend: **NS** Not started · **IP** In progress · **Impl** Implemented · **Tested** Implemented and tests ran in the session that changed it · **Dep** Deployed.
Nothing is deployed. "Tested" names the test layer; "(local)" means verified in the dev session but not by an automated test.

Last updated: 2026-12-21, after Increment 1 (Foundation) and the native/libVLC reference audit.

## Increment 1 deliverables
| Item | Status | Evidence |
| --- | --- | --- |
| Monorepo (pnpm workspace + uv) | Tested | installs, builds |
| Docker Compose (api, migrate, worker, worker-video, beat, postgres, redis, minio + init, mailpit, livekit profile, web) | Impl | `docker compose config` valid; **stack not started**: images could not be pulled in the build environment |
| Backend Dockerfile, frontend Dockerfile (standalone) | Impl | standalone server smoke-tested outside Docker; `docker build` not run |
| CI workflow (backend, frontend, budgets, e2e, Lighthouse, docker build, dependency audit) | Impl | not yet run on GitHub |
| pre-commit config | Impl | hooks not executed |
| FastAPI skeleton: settings, JSON logs, request ids, error envelope, security headers, CORS, metrics, Sentry hook | Tested | pytest (23) |
| Health: live + ready (Postgres, Redis, worker heartbeat) | Tested | pytest against real Postgres 16 / Redis; local uvicorn + worker + beat run |
| Alembic async env + baseline migration (pg_trgm, unaccent, citext) | Tested | pytest upgrade/downgrade round trip |
| Celery app, 5 queues, beat heartbeat | Tested | pytest + local worker/beat run |
| Design tokens + Tailwind 4 theme | Impl | used by every component |
| Fonts (Inter, Bricolage Grotesque, self-hosted) | Impl | build |
| Framer Motion (LazyMotion, reduced motion) | Impl | bottom-nav indicator |
| Desktop top nav (transparent → glass on scroll) | Tested | Vitest + Playwright |
| Mobile bottom nav (glass) | Tested | Vitest + Playwright (Pixel 7) |
| Error boundaries (route, root, per section), branded 404 | Tested | Vitest (section), Playwright (404); root `global-error` untested |
| Skeletons (hero, poster row) | Impl | rendered by `/home/loading.tsx` |
| Empty / error / offline states | Tested | Vitest + Playwright |
| PWA manifest, icons, service worker, offline shell | Tested | Playwright: offline reload, offline fallback, banner |
| Initial JS budget check | Tested | 196.7 KB gzip / 169.9 KB brotli vs interim 200 KB (D-007) |
| Lighthouse mobile budgets | Tested (local) | Perf 99–100, A11y 100, LCP ≈ 760 ms, CLS 0, TBT ≤ 110 ms |

## Feature checklist (whole product)
Status is NS unless stated.

**Design system** — tokens (Impl), palette no purple (Impl), typography (Impl), wordmark with orb dot (Impl), CSS orb (Impl, basic), R3F orb, Netflix-grade UX rules, desktop nav (Tested), mobile nav (Tested), loading/empty/error/offline/success states on every screen (shell only).

**2D + 3D** — Poster3D (card16x9, poster2x3, hero, top10, moment), pointer tilt + glare + rim light, touch idle sway, device-orientation toggle, hero stage (parallax, auto-rotate, picker, colour cross-fade, rising reactions), shared-element modal transition (`@modal/(.)title/[id]`), Top 10 coverflow, landing cinema hall (CSS + R3F), hosting ticket flip, feature tilt cards, capability gating for R3F, reduced-motion/Data Saver fallbacks, procedural poster generator (SVG + AVIF/WebP export), `/dev/gallery`.

**Public and onboarding** — splash, landing page, language picker (EN/Yorùbá/Hausa/Igbo), sign up, log in, verify email, forgot/reset password, Google OAuth, onboarding (genres, regions, languages, data mode), Who's watching (profiles, kids, add/edit, continue as guest).

**Guest mode** — browse/search/titles/trailers/Glow/read circles, free playback when `guest_playback_allowed`, device-local watchlist + resume, soft sign-up prompts, server-side guest limits, guest→account merge (lossless, idempotent).

**Home** — hero, party invite banner, Continue watching, Live now, Because you watched, Top 10 in country, Moments happening now, mood panel → Glow, curated rows, admin collections. Empty state (Impl).

**Browse** — Movies / Series / Anime / Regions, filter chips (type, genre, region, language, year, rating, duration, subtitles), sort, cursor infinite scroll, empty state.

**Search** — instant typo-tolerant search, autocomplete (titles, people, genres, moods), recent and popular searches, close matches, empty state → Glow.

**Title detail** — modal + full page, badges, Play/Resume, My list, Watch party, Download, Share, Rate, trailer preview rules, seasons/episodes, reaction heat bar, cast/crew, reviews with spoiler flags, More like this, rights note.

**Player** — hls.js, AV1 capability check, controls (±10 s, double-tap, seek thumbnails, volume, speed, fullscreen, PiP, shortcuts, auto-hide), Skip intro/recap, next-episode countdown, CC menu + on-demand translation, audio tracks, quality/data-mode menu with GB/h, resume, network-drop recovery, Circle/Clip/Food buttons, reactions.

**Movie Circles** — time-stamped comments, spoiler-safe window, hidden-later count, live viewer count, batched reactions, spoiler tap-to-reveal, After-the-credits thread, top comments, timestamp jump, Private/Anonymous/Public modes, rate limits/slow mode/filters, 5-minute chunks, WS `circle:{title_id}`.

**Watch parties** — accounts only, invite or code only, sign-in return-to-party, hub tabs (Invites, Live now, Upcoming, Hosting with 3D ticket, Past recap), start/join, code rules (≥8 chars, hashed, rate-limited, lockout, regenerate), room sync with drift correction, host controls, chat (replies, mentions, typing, mute/remove, slow mode), voice/video via SFU, food ordering (individual + group cart, flagged), reconnect, notifications (push, bell, Home card, email, reminders), quiet hours, audit of joins.

**Community** — groups (private/public, roles), group chat `group:{id}`, movie cards, clips in chat, spoiler tags, polls, debates (Agree/Disagree, live vote bar), shared watchlist, one-tap group party, follows, reviews, block/mute/report, moderation.

**Glow** — orb with waveforms and listening state, mic (where allowed) + text, greeting, mood chips, natural language, remembered-film search, group match, three picks with reasons, constraints, example hints, catalogue-only retrieval, rate/cost caps, prompt-injection defences.

**Clips and creators** — ≤60 s clips (rights, not after 85%), server-side HLS cut, 9:16 export with watermark + deep link, sharing, reaction videos, live commentary (synced players), creator profiles and submissions with review.

**My list and downloads** — watchlist grid with sort/filter; downloads page: quality + size, Wi-Fi only, night window, smart downloads, queue, pause/resume, network-loss resume, storage meter, expiry, delete; AES-128 HLS in Cache Storage/IndexedDB with device-bound keys; DRM titles deferred to native app.

**Notifications and email** — bell panel, notification centre, web push, email templates (party invite/reminder/live/changed, new episodes, replies/mentions, weekly picks, verify, reset, new device), per category × channel prefs, List-Unsubscribe, quiet hours, batching, dedupe, retries, bounces/complaints, SPF/DKIM/DMARC, consent records.

**Profile and settings** — account (email, password, sessions, log out everywhere, delete, export), profiles, data mode, autoplay, subtitle language/style, notification prefs, quiet hours, privacy (circle mode, who can invite, history visibility), language, accessibility (reduced motion, larger captions), guest view.

**Studio** — overview stats, catalogue + metadata editor (titles, series, seasons, episodes, genres, people, credits, countries, languages, artwork, trailers, markers), upload wizard (presigned multipart, resumable, checksum, validation), processing view, subtitle editor, rights editor, preview/review/publish/schedule, homepage collections editor, users/roles, moderation queue, audit log, system health, creator view.

**WhatsApp concierge** (§8.18, Increment 17b) — Cloud API behind `integrations/whatsapp`, webhook signature checks, templates outside the 24 h window, opt-in and STOP, Afterglow-only scope with off-topic redirect, availability cards (Available / Coming soon / Not on Afterglow, never invented), secure single-user 15-minute download deep links (never video files), account linking (one-time code or magic link), mood picks, continue watching, watchlist, party invites and reminders, new-episode checks, help, English + Pidgin first, rate and cost limits, minimal log retention.

**Monetization (P1)** — entitlement interface (single free tier), Paystack/Flutterwave, server-side verification, signed idempotent webhooks, reconciliation.

**Marketing pages** — `/`, `/experience`, `/together`, `/technology`: scroll-scrubbed 8 s journeys (canvas image sequence or all-intra MP4), LCP first frame, progressive frames, Data Saver/reduced-motion stills, real HTML copy, skip link, conversion CTA. `docs/MARKETING_VIDEO_PROMPTS.md` **blocked**: the four prompts are referenced but were not included in the build brief.

**Video pipeline** — presigned multipart upload, probe, H.264 ladder 240–1080p (4K flagged), aligned 4–6 s segments, per-title capped CRF, thumbnails/sprites, auto subtitles (STT → WebVTT), on-demand translation cached, AV1 ladder on low-priority queue, signed playback URLs, private buckets, managed-provider adapter, later: super-resolution, P2P (opt-in, Wi-Fi only).

**Performance** — budgets in CI: bundle (Tested, interim budget), Lighthouse LCP/CLS/TBT (Tested locally; CI not yet run), cached read p95 ≤ 200 ms (NS), video start < 2 s (NS), chat < 300 ms (NS), 60 fps on mid-range Android (NS), data modes (NS), k6 (NS).

**Security** — security headers (Tested, API + web), strict CORS (Tested), validation envelope (Tested), request-id sanitising (Tested); Argon2, sessions/CSRF, RBAC, MFA for staff, rate limits, upload checks, signed URLs, audit logs, CSP for web, SSRF-safe egress, WebSocket auth, data export/deletion: NS.

## Ambiguities to confirm
1. **Initial JS budget** (< 150 KB gzipped) is below what Next.js itself ships (171.9 KB). See D-007 for options.
2. **"Discover"** nav item has no route in §12. Assumed a browse-by-region/genre/mood hub with Glow entry (D-005).
3. **Marketing video prompts** for `docs/MARKETING_VIDEO_PROMPTS.md` were not supplied.
4. **Commit attribution**: CLAUDE.md rule 13 says no assistant attribution; honoured.
5. **"Moments happening now"** with no live viewers yet: assumed hidden until there is activity.
6. **Kids profile age ceiling** values per country rating system are not specified.

## Native Android app (docs/NATIVE_LIBVLC.md)
Nothing is built yet: no Android project exists. The reference audit is done (`docs/LIBVLC_API_AUDIT.md`, `docs/THIRD_PARTY.md`).

**Architecture** — Kotlin + Compose + themed Material 3, multi-module (`app`, `core:design|network|data|player`, `feature:*`), MVVM + StateFlow, Hilt, Retrofit/OkHttp generated from OpenAPI, WebSockets, Room, DataStore, WorkManager, Coil (AVIF/WebP), FCM, LiveKit, minSdk 24, AAB with ABI splits.

**Player core** — `PlayerEngine` interface; `LibVlcEngine` (one shared LibVLC, MediaCodec hardware decoding with fallback, data modes through `adaptive-*` options, H.264 always, AV1 via dav1d with a per-device smoothness check and H.264 fallback, AES-128 HLS with our key endpoint, WebVTT and external translated tracks via `addSlave`, party sync by rate nudging 0.95–1.05 for 0.5–3 s drift and seek at ≥ 3 s, backoff recovery, Chromecast casting except DRM titles, PiP, MediaSession); `ExoDrmEngine` (Media3 + Widevine) chosen by the backend's `engine` field from `drm_required`; engine-agnostic Compose player UI.

**Offline downloads** — rights-gated button, quality with real sizes, Wi-Fi-only default, night window, smart series downloads, queue, pause/resume, survive app kill, storage meter, SD card, expiry, delete; DRM-free files encrypted at rest (AES-GCM, Keystore key bound to account + device), licence expiry and silent renewal, playback via local decrypting proxy or media callbacks (no clear files); DRM titles via Media3 DownloadManager + Widevine offline; offline progress, reactions and comments queued in Room; `afterglow://download/{title}?token=…` WhatsApp links verified server-side.

**Look and feel** — Poster3D via `graphicsLayer` (touch, optional gyroscope), hero parallax, Top 10 carousel, orb (AGSL on Android 13+, gradient below), shared-element transitions, reduced motion and Data Saver fallbacks, 60 fps, baseline profiles, startup < 2 s on a 2 GB device.

**Parity** — every viewer-facing web feature, Android speech for Glow, deep links from web, email, push and WhatsApp. Studio stays web-only.

**Licensing** — Open-source licences screen, written source offer, no VLC branding, THIRD_PARTY review (**blocking for release**: GPL components found in `libvlc-all`, D-019).

**Ambiguities**
1. Android timing: the native plan starts after web Increment 8, while its first task says to start Android step 1 now (D-018).
2. The GPL components in `libvlc-all` contradict the LGPL premise (D-019).
3. `--avcodec-hw=any` in the spec does not apply on Android (D-017).
4. The native spec cites `AFTERGLOW_CLAUDE_CODE_PROMPT_v2.md` as master; the repository's `CLAUDE.md` is now v2.2.
5. The target low-end test device or emulator profile has not been named.
