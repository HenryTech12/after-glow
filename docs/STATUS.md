# Status

Legend: **NS** Not started · **IP** In progress · **Impl** Implemented · **Tested** Implemented and tests ran in the session that changed it · **Dep** Deployed.
Nothing is deployed. "Tested" names the test layer; "(local)" means verified in the dev session but not by an automated test.

Last updated: 2026-12-26, Phase B: Increment 9 (Movie Circles and reactions on the real API with a WebSocket gateway, D-077) implemented and tested locally; the web app uses it through the `circles` live area. Mock stays the default.

## Increment 3 progress (in progress)

| Slice                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Status         | Evidence                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3a Mock API (in-process MSW, D-028), 43 original seed titles, contract types                                                                                                                                                                                                                                                                                                                                                                              | Tested         | Vitest `mock-api` (22)                                                                                                                                                   |
| 3a Home on mock data (hero, Top 10, Moments, moods, curated rows)                                                                                                                                                                                                                                                                                                                                                                                         | Tested         | Playwright `catalogue.spec`; Lighthouse 5-run (see report)                                                                                                               |
| 3a Browse: Movies, Series, Anime, Discover with URL-synced filters and infinite scroll                                                                                                                                                                                                                                                                                                                                                                    | Tested         | Vitest + Playwright                                                                                                                                                      |
| 3a Search: autocomplete, typo tolerance, recent/popular, Glow empty state                                                                                                                                                                                                                                                                                                                                                                                 | Tested         | Vitest + Playwright                                                                                                                                                      |
| 3a Title modal (intercepted route) and full page                                                                                                                                                                                                                                                                                                                                                                                                          | Tested         | Playwright                                                                                                                                                               |
| 3a My list (device-local, D-030)                                                                                                                                                                                                                                                                                                                                                                                                                          | Tested         | Vitest + Playwright                                                                                                                                                      |
| 3a First-route budget: motion islands, lazy Home sections, static-then-interactive hero (D-035)                                                                                                                                                                                                                                                                                                                                                           | Tested         | `check:bundle` /home 155.5 KB gzip, 5.5 KB over the 150 KB target (D-035); Vitest `hero-static` (byte-identical markup); Playwright `hero-swap.timing`                   |
| 3a CI Lighthouse warm-up (D-036)                                                                                                                                                                                                                                                                                                                                                                                                                          | Tested (local) | `lhci autorun` with `scripts/start-warm.mjs`                                                                                                                             |
| 3b Player `/watch/[id]` (D-038): hls.js (lazy), H.264/AV1 ladder choice, data modes with GB/h, seek bar with buffered range and thumbnails, ±10 s, double tap, keyboard shortcuts, auto-hide, Skip intro/recap, next-episode countdown, CC menu with on-demand translation, audio menu, speed, PiP, fullscreen (landscape on phones), resume, network-drop recovery                                                                                       | Tested         | Vitest `player` (22); Playwright `player.spec` (desktop + Pixel 7); fullscreen/orientation lock and PiP not asserted by a test                                           |
| 3b Original sample media (`scripts/make-sample-media.mjs`)                                                                                                                                                                                                                                                                                                                                                                                                | Tested (local) | generated here with FFmpeg 6 + SVT-AV1; frames checked by eye; files asserted by Vitest                                                                                  |
| 3b Device-local progress, Resume / Start over on title pages, episode progress, Home Continue watching and Because you watched                                                                                                                                                                                                                                                                                                                            | Tested         | Vitest + Playwright; `/home` 155.9 KB gzip (cap 156)                                                                                                                     |
| 3b Trailer preview (muted autoplay outside Data Saver / reduced motion, one at a time)                                                                                                                                                                                                                                                                                                                                                                    | Tested         | Playwright                                                                                                                                                               |
| 3b `next dev` route fix: `/no-connection` and `/watch` reachable (D-038)                                                                                                                                                                                                                                                                                                                                                                                  | Tested         | Playwright                                                                                                                                                               |
| 3c Accounts on mock data (D-039): sign up, sign in, sign out, verify email, forgot and reset password, Google sign-in (preview), lockout, no account enumeration, safe redirects                                                                                                                                                                                                                                                                          | Tested         | Vitest `accounts` (20); Playwright `auth.spec` (desktop + Pixel 7)                                                                                                       |
| 3c Onboarding (genres, countries, languages, data mode suggested from the connection)                                                                                                                                                                                                                                                                                                                                                                     | Tested         | Playwright                                                                                                                                                               |
| 3c Who's watching?: profiles, add / edit / delete, Kids profile (age limit enforced at playback), Continue as guest                                                                                                                                                                                                                                                                                                                                       | Tested         | Vitest + Playwright. Lists are not yet filtered for kids profiles in mock mode (D-039)                                                                                   |
| 3c Guest → account merge (watchlist and progress, lossless, idempotent) and per-profile library sync                                                                                                                                                                                                                                                                                                                                                      | Tested         | Vitest (merge rules, idempotency, per-profile isolation); Playwright (watchlist merge, sign out and back in). Progress sync through the UI is covered by unit tests only |
| 3c Signed-in shell (Sign in / avatar) from a pre-paint hint, no client code                                                                                                                                                                                                                                                                                                                                                                               | Tested         | Vitest + Playwright; `/home` 155.976 KB gzip (cap 156)                                                                                                                   |
| 3d Profile and settings (D-040): device settings (data mode, autoplay next and previews, default subtitles, size and background with preview, app language, reduce motion, larger subtitles, device tilt) for guests and accounts; account settings (notifications per category × channel, quiet hours, privacy); account management (change password, devices, sign out, sign out everywhere, data export, delete account)                               | Tested         | Vitest `settings` (10); Playwright `settings.spec` (desktop + Pixel 7); `/settings` 154.2 KB gzip. Web push sending and UI translations are not built (D-040)            |
| 3e Watch parties (D-042): hub with Start a party, Join with code, Invites / Live now / Upcoming / Hosting (3D ticket, lock, approve joins, shared control, change time, transfer, cancel/end, requests) / Past (recap, Watch again); room with synced playback, drift correction, host control, chat (replies, mentions, typing, slow mode, mute, remove), reactions; lobby; Add to calendar; Home invite banner and Live now; Watch party on title pages | Tested         | Vitest `parties` (16); Playwright `parties.spec` (desktop + Pixel 7). Voice/video bubbles and food ordering not built (D-042)                                            |
| 3e Notifications (D-042): bell with unread count and panel, notification centre, invite actions, reminders, party live, cancelled, new episodes, mentions; in-app preferences respected                                                                                                                                                                                                                                                                   | Tested         | Vitest `parties`; Playwright `parties.spec`. Push and email sending: Increment 12                                                                                        |
| 3f Movie Circles (D-043): spoiler-safe timestamped comments in the player and on title pages, hidden-later count, After the credits at 90% or "I've finished", privacy modes, spoiler tap-to-reveal, top comments, likes, slow mode, filter, batched reactions, live count; clips ≤60 s before 85%, public 9:16 clip page with share to WhatsApp and the share sheet                                                                                      | Tested         | Vitest `community` (circles, clips); Playwright `community.spec`. Server-side cut and MP4 export: Increment 14                                                           |
| 3f Community (D-044): groups (public/private, invite links, roles), group chat with movie cards, clips, polls, debates, spoiler tags; shared watchlist; group watch party; follows, block, mute, report; ratings and reviews                                                                                                                                                                                                                              | Tested         | Vitest `community`; Playwright `community.spec`                                                                                                                          |
| 3g Glow (D-045): orb with waveforms and listening, greeting by profile name, mood chips, plain-language requests, remembered films, group picks, constraints, cycling hints, three picks with "why this pick", age-safe, off-topic redirect, rate limit                                                                                                                                                                                                   | Tested         | Vitest `glow`; Playwright `glow-downloads.spec`. Real AI provider: Increment 13                                                                                          |
| 3g Downloads (D-046): quality picker with sizes, Wi-Fi only, night window, smart downloads, queue, pause/resume, resume after network loss, storage meter, expiry and renew, delete watched/all, offline playback through the service worker                                                                                                                                                                                                              | Tested         | Vitest `downloads`; Playwright `glow-downloads.spec` (plays offline). AES-128 device-bound keys: Increment 15                                                            |
| 3h Studio (D-047): roles, overview and analytics, catalogue list, metadata editor (markers, seasons, episodes, credits, artwork), upload wizard (validation, checksum, presigned multipart, resumable), processing view with retry, subtitle editor, rights editor, preview/review/publish/schedule, collections editor, users and roles, moderation queue, audit log, system health, creator submissions                                                 | Tested         | Vitest `studio`; Playwright `studio.spec`. Studio edits reach the viewer catalogue in Increment 5                                                                        |
| 3i Landing, splash and marketing pages (D-048): `/` for signed-out visitors (cinema hall, email capture, Google, browse as guest, language picker, feature cards, final CTA, footer), splash, `/experience`, `/together`, `/technology` scroll journeys with placeholder frames and stills fallback, Help/Privacy/Terms/For creators                                                                                                                      | Tested         | Playwright `marketing.spec`, `shell.spec`. Real journey videos and reviewed translations/legal texts still to come                                                       |
| 3j Increment 3 close-out: Continue watching for {profile name}; hero layout-shift flake fixed at the cause (D-050); unsent library changes kept (D-051); bundle pass (D-052)                                                                                                                                                                                                                                                                              | Tested         | Vitest, Playwright, CI timing step (10 first attempts, one worker)                                                                                                       |
| 3k Card motion on demand (D-054): framer-free cards, tilt driver after load on fine pointers only, measured card-to-modal flight; browse first page rendered on the server (D-055); Lighthouse CI on /title, /movies, /watch with per-route caps (D-056); title section heading order                                                                                                                                                                     | Tested         | Vitest `poster3d`, `poster-tilt-loading`, `hero-static`; Playwright `card-motion.spec`, `gallery.spec`, `catalogue.spec`; Lighthouse CI                                  |
| 3l TanStack Query on demand (D-057): browse and search render server data with plain React and load TanStack Query only for the next page or a retry (a filter or sort change is rendered by the server, with the grid dimmed meanwhile); `/search` renders per request; My list uses plain fetch; caps `/movies` 163, `/search` 164, `/mylist` 162 KB                                                                                                    | Tested         | Vitest; Playwright `query-on-demand.spec`, `catalogue.spec`; bundle check                                                                                                |
| 3m Phone layout fix (D-058): browse pages no longer wider than the screen (filter labels contained, `<main>` clips the cards' 3D overflow); search no longer writes `?q=` onto a title opened from it                                                                                                                                                                                                                                                     | Tested         | Playwright `mobile-layout.spec` (Pixel 7 and 360 px: 7 entry points × modal and page, every route signed out and in), `catalogue.spec` ×15                               |
| 3n Phone layout pass (D-059): Settings switch knob inside its track (on and off); header and bottom nav solid over content (Chrome had no blur); marketing header fits 360 px and turns solid on scroll                                                                                                                                                                                                                                                   | Tested         | Audit of 100 page states at 360/412 px; Playwright `mobile-layout.spec` (every route × both phones, switches on/off), full e2e 198 passed                                |
| 3o Main-thread work (D-060): title view server-rendered with client islands; trailer uses native HLS where available and attaches on screen after idle; Circle and rating load near the screen; deferred sections above a loaded one load with it; hero-tilt timing timed in the page (median of 5 after warm-up) | Tested | Lighthouse 5-run, Vitest `deferred-section`, Playwright full suite and timing project; CI numbers in the increment report |
| 3p Lighthouse gate (D-061): 7 runs per route, per-route assertions, one re-measure of a failing route, every run in the job summary; temporary /watch TBT cap 300 ms (all other routes 200 ms) | Implemented | Gate run locally (1 run per URL) to check per-route caps, re-measure and report filing; CI result in the report |

## Phase B plan: requirements carried from Increment 3

Phase B starts after the owner's phone walkthrough and fix list. These are requirements for its increments, on top of section 15 of CLAUDE.md:

- **Catalogue, browse and search APIs are Redis-cached with explicit invalidation (Increment 5).** `/movies`, `/series`, `/anime`, `/discover` (D-055) and `/search` (D-057) now render per request and call `GET /titles`, `GET /catalogue/facets`, `GET /search` and `GET /search/popular` on every page view, so these reads must be served from Redis.
  - Cache key: the normalised query (filters, sort, cursor, limit), plus the viewer's territory and age ceiling, since availability depends on them.
  - Invalidation is explicit, never TTL alone. On a publish, unpublish, metadata edit, rights or territory change, or a collection edit in Studio, delete the affected keys, through a version counter per catalogue scope.
  - A short TTL is a safety net only.
  - Target: the section 6 budget of p95 ≤ 200 ms for cached reads, checked with k6 (step 18).
- **Video pipeline (Increment 7):** the full 240p–1080p H.264 ladder. The 720p cap applies only to the placeholder test media.

## Increment 1 deliverables

| Item                                                                                                                    | Status         | Evidence                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| Monorepo (pnpm workspace + uv)                                                                                          | Tested         | installs, builds                                                                                              |
| Docker Compose (api, migrate, worker, worker-video, beat, postgres, redis, minio + init, mailpit, livekit profile, web) | Impl           | `docker compose config` valid; **stack not started**: images could not be pulled in the build environment     |
| Backend Dockerfile, frontend Dockerfile (standalone)                                                                    | Impl           | standalone server smoke-tested outside Docker; `docker build` not run                                         |
| CI workflow (backend, frontend, budgets, e2e, Lighthouse, docker build, dependency audit)                               | Impl           | not yet run on GitHub                                                                                         |
| pre-commit config                                                                                                       | Impl           | hooks not executed                                                                                            |
| FastAPI skeleton: settings, JSON logs, request ids, error envelope, security headers, CORS, metrics, Sentry hook        | Tested         | pytest (23)                                                                                                   |
| Health: live + ready (Postgres, Redis, worker heartbeat)                                                                | Tested         | pytest against real Postgres 16 / Redis; local uvicorn + worker + beat run                                    |
| Alembic async env + baseline migration (pg_trgm, unaccent, citext)                                                      | Tested         | pytest upgrade/downgrade round trip                                                                           |
| Celery app, 5 queues, beat heartbeat                                                                                    | Tested         | pytest + local worker/beat run                                                                                |
| Design tokens + Tailwind 4 theme                                                                                        | Impl           | used by every component                                                                                       |
| Fonts (Inter, Bricolage Grotesque, self-hosted)                                                                         | Impl           | build                                                                                                         |
| Framer Motion (LazyMotion, reduced motion)                                                                              | Impl           | bottom-nav indicator                                                                                          |
| Desktop top nav (transparent → glass on scroll)                                                                         | Tested         | Vitest + Playwright                                                                                           |
| Mobile bottom nav (glass)                                                                                               | Tested         | Vitest + Playwright (Pixel 7)                                                                                 |
| Error boundaries (route, root, per section), branded 404                                                                | Tested         | Vitest (section), Playwright (404); root `global-error` untested                                              |
| Skeletons (hero, poster row)                                                                                            | Impl           | `/home/loading.tsx` removed in Increment 3 (D-031); skeletons used by Browse, Search and section placeholders |
| Empty / error / offline states                                                                                          | Tested         | Vitest + Playwright                                                                                           |
| PWA manifest, icons, service worker, offline shell                                                                      | Tested         | Playwright: offline reload, offline fallback, banner                                                          |
| Initial JS budget check                                                                                                 | Tested         | 196.7 KB gzip / 169.9 KB brotli vs interim 200 KB (D-007)                                                     |
| Lighthouse mobile budgets                                                                                               | Tested (local) | Perf 99–100, A11y 100, LCP ≈ 760 ms, CLS 0, TBT ≤ 110 ms                                                      |

## Increment 2 deliverables

| Item                                                                                                                                                                 | Status         | Evidence                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Procedural poster generator (`lib/art`): 6 scenes, 5 subjects, 8 palettes, layered SVG                                                                               | Tested         | Vitest: determinism, uniqueness, well-formed SVG, no purple in palettes or any generated colour                                                                                                          |
| Build-time export: layered SVGs + AVIF/WebP at 1x/2x/3x (`scripts/export-art.mjs`)                                                                                   | Tested (local) | runs before `dev` and `build`; 8 sample titles, 1.4 MB total, largest file 18.7 KB; unchanged titles skipped                                                                                             |
| `ArtImage` (`<picture>`, AVIF → WebP, reserved size, priority, gradient fallback)                                                                                    | Tested         | Vitest + Playwright (no broken images)                                                                                                                                                                   |
| `Poster3D`: card16x9, poster2x3, hero, top10, moment                                                                                                                 | Tested         | Vitest (variants, layers, fallbacks, actions, progress, meter); Playwright (tilt, spring back, touch tap)                                                                                                |
| Pointer tilt (±8° / ±12°, springs, rAF-sampled), glare, rim light, shadow, hover/focus lift                                                                          | Tested         | Vitest + Playwright (desktop)                                                                                                                                                                            |
| Touch: no hover tilt, CSS idle sway on hero, opt-in device-orientation tilt with iOS permission                                                                      | Impl           | sway and orientation not covered by an automated test; permission helper unit-tested                                                                                                                     |
| Hero stage: parallax layers, scroll parallax, featured poster, 2D copy and actions, 10 s rotation with all pauses, picker, pause button, particles, rising reactions | Tested         | Vitest (rotation, pauses, picker, actions, Data Saver); Playwright (reduced motion)                                                                                                                      |
| Top 10 coverflow: rotateY/translateZ/dim, outlined numerals, keys, buttons, swipe, live region                                                                       | Tested         | Vitest + Playwright                                                                                                                                                                                      |
| Orb: CSS (breath, swirl, stars, halo, waveforms, listening/speaking) and lazy WebGL shader orb                                                                       | Tested         | Vitest (CSS orb); Playwright (one canvas at a time)                                                                                                                                                      |
| Cinema hall: CSS and lazy WebGL (instanced seats, beam, dust, screen artwork)                                                                                        | Tested         | Playwright (WebGL mode on capable device, canvas removed after)                                                                                                                                          |
| Hosting ticket flip (Copy, Share to WhatsApp, Regenerate, controls back face, inert hidden face, focus moves)                                                        | Tested         | Vitest + Playwright                                                                                                                                                                                      |
| Detail modal with shared `layoutId` (Escape, backdrop, focus trap, focus return, scroll lock)                                                                        | Tested         | Vitest + Playwright. Intercepting route `@modal/(.)title/[id]` waits for title pages (Increment 3)                                                                                                       |
| Motion policy: OS reduced motion, user reduce-motion, Data Saver (setting or browser hint)                                                                           | Tested         | Vitest + Playwright                                                                                                                                                                                      |
| WebGL capability gate (reduced motion, Data Saver, memory ≥ 4 GB, ≥ 4 cores, WebGL2)                                                                                 | Tested         | Vitest                                                                                                                                                                                                   |
| Device preferences store (data mode, reduce motion, device tilt; validated on load)                                                                                  | Tested         | Vitest + Playwright (persists across reload)                                                                                                                                                             |
| `/dev/gallery` (dev only, or `ENABLE_DEV_GALLERY=1`; noindex)                                                                                                        | Tested         | Vitest (gate) + Playwright (35 e2e incl. 10 gallery)                                                                                                                                                     |
| First-route JS budget                                                                                                                                                | Tested         | `/home` 197.3 KB gzip (was 196.7), interim 200 KB (D-007)                                                                                                                                                |
| Lighthouse mobile                                                                                                                                                    | Tested (local) | `/home`: Perf 0.99–1.0, A11y 1.0, LCP ≈ 760 ms, CLS 0, TBT 86–129 ms. `/dev/gallery` (whole kit on one page): Perf 0.94–0.99, A11y 1.0, LCP ≈ 915 ms, CLS 0.041, TBT median 181 ms (134–281 across runs) |

## Feature checklist (whole product)

Status is NS unless stated.

**Design system** — tokens (Impl), palette no purple (Tested for art), typography (Impl), wordmark with orb dot (Impl), CSS orb (Tested), R3F orb (Tested), Netflix-grade UX rules, desktop nav (Tested), mobile nav (Tested), loading/empty/error/offline/success states on every screen (shell only).

**2D + 3D** — all Tested except as noted (see Increment 2 table): Poster3D (5 variants), pointer tilt + glare + rim light, touch idle sway (Impl), device-orientation toggle (Impl), hero stage, shared-element modal (component Tested; intercepting route `@modal/(.)title/[id]` Tested in Increment 3), Top 10 coverflow, cinema hall (CSS + R3F), hosting ticket flip, feature tilt cards (NS: landing page, Increment 3), capability gating for R3F, reduced-motion/Data Saver fallbacks, procedural poster generator, `/dev/gallery`.

**Public and onboarding** — splash, landing page, language picker (EN/Yorùbá/Hausa/Igbo), sign up, log in, verify email, forgot/reset password, Google OAuth, onboarding (genres, regions, languages, data mode), Who's watching (profiles, kids, add/edit, continue as guest).

**Guest mode** — browse/search/titles/trailers/Glow/read circles, free playback when `guest_playback_allowed`, device-local watchlist + resume, soft sign-up prompts, server-side guest limits, guest→account merge (lossless, idempotent).

**Home** — Tested on mock data: hero, Top 10 in country, Moments happening now, mood panel (→ `/discover?mood=` until Glow, D-032), curated rows. NS: party invite banner, Continue watching, Live now, Because you watched, admin collections.

**Browse** — Tested on mock data: Movies / Series / Anime / Discover pages, filter chips (type, genre, region, language, year, rating, duration, subtitles, mood), sort, cursor infinite scroll, empty state. NS: dedicated Regions page (region filter lives on every browse page).

**Search** — Tested on mock data: instant typo-tolerant search, autocomplete (titles, people, genres, moods), recent and popular searches, close matches, empty state → Glow (`/glow` route NS).

**Title detail** — Tested on mock data: modal + full page, badges, Play (links to `/watch`, player NS), My list (device-local), Share, seasons/episodes, reaction heat bar, cast/crew, reviews with spoiler tap-to-reveal, More like this, availability note. NS: Resume, Watch party, Download, Rate, trailer preview.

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

**Marketing pages** — `/`, `/experience`, `/together`, `/technology`: scroll-scrubbed 8 s journeys (canvas image sequence or all-intra MP4), LCP first frame, progressive frames, Data Saver/reduced-motion stills, real HTML copy, skip link, conversion CTA. The four prompts are in `docs/MARKETING_VIDEO_PROMPTS.md`; the videos themselves are not supplied yet, so the pages run on placeholder frames (D-048).

**Video pipeline** — presigned multipart upload, probe, H.264 ladder 240–1080p (4K flagged), aligned 4–6 s segments, per-title capped CRF, thumbnails/sprites, auto subtitles (STT → WebVTT), on-demand translation cached, AV1 ladder on low-priority queue, signed playback URLs, private buckets, managed-provider adapter, later: super-resolution, P2P (opt-in, Wi-Fi only).

**Performance** — budgets in CI: bundle (Tested, interim budget), Lighthouse LCP/CLS/TBT (Tested locally; CI not yet run), cached read p95 ≤ 200 ms (Tested, local k6 and CI), video start < 2 s (NS), chat < 300 ms (NS), 60 fps on mid-range Android (NS), data modes (NS), k6 (Tested for catalogue reads).

**Security** — security headers (Tested, API + web), strict CORS (Tested), validation envelope (Tested), request-id sanitising (Tested); Argon2, sessions/CSRF, RBAC, MFA for staff, rate limits, upload checks, signed URLs, audit logs, CSP for web, SSRF-safe egress, WebSocket auth, data export/deletion: NS.

## Ambiguities to confirm

1. **Initial JS budget** (< 150 KB gzipped) is below what Next.js itself ships (171.9 KB). See D-007 for options. _Resolved:_ `/home` hard cap 160 KB (D-037, D-041); other routes ≤ 150 KB before Phase B, with the end-of-Increment-3 pass in D-052.
2. **"Discover"** nav item has no route in §12. Assumed a browse-by-region/genre/mood hub with Glow entry (D-005).
3. **Marketing video prompts** for `docs/MARKETING_VIDEO_PROMPTS.md` were not supplied. _Resolved:_ supplied in spec v2.3 and copied into that file.
4. **Commit attribution**: CLAUDE.md rule 13 says no assistant attribution; honoured.
5. **"Moments happening now"** with no live viewers yet: assumed hidden until there is activity.
6. **Kids profile age ceiling** values per country rating system are not specified.
7. **Party code format**: resolved by the owner on 2026-12-22: `GLOW-XXXX-XXXX`, 8 characters from an alphabet without 0/O/1/I/L (D-029).
8. **Gallery TBT**: the gallery puts the whole kit on one page and its single-run TBT varies 134–281 ms (median 181) under simulated mobile throttling. Real pages use a subset; Home is re-measured with the hero and coverflow in Increment 3.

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

## Increment 4: accounts on the real API

| Feature | Status | Evidence |
| --- | --- | --- |
| Tables and migration 0002 (users, oauth_accounts, sessions, email_tokens, profiles, library, guest merges, settings, notification prefs, roles, user_roles, audit_logs, email_events) | Tested | `alembic upgrade`/`downgrade` round trip in pytest and CI |
| Sign-up, sign-in, sign-out, sessions list, sign out everywhere; httpOnly cookie, hashed tokens, CSRF header (D-065) | Tested | pytest `test_auth_api.py`; Playwright `live-auth.spec.ts` (CI job `e2e-live`) |
| Argon2id passwords; per-IP rate limits (Redis) | Tested | pytest |
| Sign-in slowdown per email (after 3) and per IP (after 10), Turnstile challenge from 3 per email / 10 per IP, no lockout (D-066) | Tested | pytest `test_auth_api.py`, `test_captcha_cli.py`; Playwright `auth.spec.ts`, `live-auth.spec.ts` (preview check; real Turnstile needs keys) |
| Sign-up answers "check your email" for new and taken addresses; the link creates the account; the owner of a taken address is emailed (D-066) | Tested | pytest; Playwright `live-auth.spec.ts` reads both emails from Mailpit |
| Sessions: 30-day absolute, 14-day idle; new token on sign-in, password change, two-step check and role change (D-066) | Tested | pytest `test_auth_api.py`, `test_studio_mfa_api.py` |
| Verify email and password reset links (single use, 24 h / 1 h), no account enumeration | Tested | pytest |
| Google sign-in (PKCE, state, nonce, claim checks, linking, no open redirect) | Tested | pytest with a stand-in token endpoint; not run against Google (needs keys) |
| Profiles (5 max, Kids), library (watchlist, progress), lossless idempotent guest merge | Tested | pytest; Playwright `live-auth.spec.ts` (My list kept on the server) |
| Account settings, data export | Tested | pytest |
| Account deletion: 7-day grace period, keep-my-account link, hourly purge task (D-066) | Tested | pytest `test_profiles_library_api.py`; Playwright `settings.spec.ts` (mock) |
| RBAC with staff TOTP MFA, Studio roles, audit log, last-admin guard | Tested | pytest `test_studio_mfa_api.py` |
| TOTP backup codes (10, shown once, HMAC-stored, single use, regenerated with a fresh TOTP code) and the Studio two-step screen (D-066) | Tested | pytest; Playwright `live-studio.spec.ts` against the real API |
| First admin by operator command (`python -m app.cli grant-role`) | Tested | pytest `test_captcha_cli.py`; used by `live-studio.spec.ts` |
| Email through Celery priority queues, Redis daily cap, Brevo provider (D-063) | Tested | pytest `test_email.py` (Brevo through a mock transport); no real Brevo send (needs keys) |
| Web app: accounts area live behind `NEXT_PUBLIC_API_LIVE_AREAS=auth`, mock identity bridge | Tested | Vitest `live-areas.test.ts`; Playwright `live-auth.spec.ts`; default build unchanged (mock) |
| API contract tests for every account endpoint | Tested | pytest `test_contract.py` plus per-endpoint allow/deny tests |
| Not deployed | NS | The Vercel preview stays all-mock until an API host exists |

## Increment 5: catalogue on the real API

| Feature | Status | Evidence |
| --- | --- | --- |
| Migration 0004: catalogue tables, `unaccent` + `pg_trgm`, `f_unaccent`, trigram and full-text indexes, reference data; library foreign keys to titles | Tested | pytest (upgrade, downgrade, upgrade); `alembic check` clean |
| Seed command with the mock's 43 original titles (`python -m app.cli seed-catalogue`) | Tested | pytest; used by `e2e-live` and k6 |
| Home, facets, titles (filters, sorts, cursors), title, similar, people's titles | Tested | pytest `test_catalogue_api.py`, `test_contract.py` |
| Availability on the server: status, licence record, window, territory allow/deny, age by territory (D-067) | Tested | pytest; Playwright `live-catalogue.spec.ts` (territory change in Studio hides the title from a viewer) |
| Search with diacritic folding (Yorùbá, Igbo, Hausa), typos, people, genres, moods; popular searches | Tested | pytest; Playwright `live-catalogue.spec.ts` |
| Redis cache: generation invalidation, single flight, jittered TTL capped at licence boundaries, Redis-down fallback | Tested | pytest `test_catalogue_cache.py`; k6 |
| Studio catalogue: titles create/edit/delete, rights with licence record and `drm_required`, status gate, scheduled publish (`catalogue.tick`), collections, licences ending within 30 days | Tested | pytest `test_catalogue_studio_api.py`; Playwright `live-catalogue.spec.ts`; Vitest `studio.test.ts` (mock parity) |
| Web app: catalogue area live behind `NEXT_PUBLIC_API_LIVE_AREAS=catalogue`; viewer country and IP forwarded with `RENDER_KEY`; unavailable-title states | Tested | Vitest `live-areas.test.ts`; Playwright `live-catalogue.spec.ts` |
| /movies loads its next page only after the viewer scrolls (D-068) | Tested | Playwright `query-on-demand.spec.ts`; Lighthouse TBT median 256 → 95 ms (local) |
| Large screens: the next page loads without input only when the first leaves the screen unfilled (D-069) | Tested | Playwright `browse-large-screens.spec.ts` (1920×1080, 2560×1440, 1080×1920, 2160×3840) |
| Live server-render cache per territory, age ceiling and sign-in, cleared by the catalogue version (D-069) | Tested | pytest (scope, version, named ceiling); Playwright `live-catalogue.spec.ts` |
| Lighthouse on the live build, report only (D-069) | Implemented | `pnpm lighthouse:live`, local run; CI job `e2e-live` |
| RENDER_KEY server-only, constant time, required in staging/production, rotatable; forged viewer headers ignored (D-069) | Tested | pytest `test_config.py`, `test_catalogue_api.py`; CI grep of client files; build fails on a client import (checked by hand) |
| `app.cli create-test-user` for live e2e setup (D-069) | Tested | pytest `test_captcha_cli.py`; live specs |
| Not deployed | NS | The Vercel preview stays all-mock until an API host exists |

## Increment 6: Studio direct upload

| Feature | Status | Evidence |
| --- | --- | --- |
| Migration 0005: `upload_sessions` (with the rights declaration and licence link), `media_assets`, `processing_jobs` (stage incl. `waiting`, ladder, error) | Tested | pytest (`test_migrations.py`: upgrade/downgrade, no model drift) |
| `integrations/storage` (S3: MinIO locally, R2 when deployed); MinIO built from source; buckets command | Tested | pytest against real MinIO; MinIO image built and healthy locally |
| Upload API: start/resume, part URLs signed per SHA-256, status from storage, complete with Idempotency-Key, cancel, jobs, retry; roles; rate limits; audit | Tested | pytest `test_uploads_api.py` (23), `test_contract.py` |
| Per-part SHA-256 verified by storage, whole-file composite checked, no reread (D-070) | Tested | pytest (changed bytes 400, another checksum 403, wrong whole checksum 422) |
| Sandboxed ffprobe (no network, read-only, limits, nobody) through a one-URL relay; declared type checked; `waiting` stage with the planned ladder | Tested | pytest `test_uploads_check.py` (21, real Docker sandbox and FFmpeg files) |
| Unfinished uploads aborted after 7 days (beat task) | Tested | pytest; R2 lifecycle rule in RUNBOOK (not applied: no R2 account yet) |
| Rights declaration required, stored with a licence snapshot | Tested | pytest; Playwright `studio.spec.ts`, `live-uploads.spec.ts` |
| Creator storage quota (50 GB default) at upload start | Tested | pytest |
| Uploads bucket CORS: exact origins, PUT only, ETag exposed | Implemented | `app.cli storage-cors` (R2; MinIO has no per-bucket CORS and uses the origin variable); live e2e reads the ETag cross-origin from MinIO |
| Uploader: 4 parallel parts (3 metered), per-part retry with backoff, new URL on 403, waits offline, pause/resume/cancel, resume after reload, metered warning | Tested | Vitest `upload.test.ts`; Playwright `live-uploads.spec.ts` (12 MB, two parts, reload, only part 2 sent, check passes) |
| Web app: uploads area live behind `NEXT_PUBLIC_API_LIVE_AREAS=uploads`; mock follows the same contract | Tested | Vitest `live-areas.test.ts`, `studio.test.ts`; Playwright `studio.spec.ts` |
| Browse: cards near 240 px, up to 9 columns on wide screens (D-070) | Tested | Playwright `browse-large-screens.spec.ts` |
| Not deployed | NS | No R2 bucket or media worker host yet |

## Increment 7: the encoder

| Feature | Status | Evidence |
| --- | --- | --- |
| Migration 0006: `renditions` (per-output status, progress, size, bitrates, encode time, error); asset media prefix, publish time, extras; title media, duration, video size | Tested | pytest `test_migrations.py` (upgrade/downgrade, no model drift) |
| FFmpeg in the sandbox (no network, read-only input relay, write-only scratch, CPU/memory/pid/file limits, time and output limits scaled to the film, watchdog) | Tested | pytest `test_video_encode.py` (real Docker sandbox and FFmpeg) |
| Ladder 240–1080p, never upscaled, 16:9 box with rotation and sample aspect; half rate ≤ 480p above 31 fps; aligned 4 s keyframes and segments | Tested | pytest `test_video_plan.py` (24); keyframe spacing checked on real output |
| H.264 capped CRF (Main < 720p, High ≥ 720p), fMP4 HLS, master playlist with measured bandwidth and codecs; published when H.264 is done | Tested | pytest (title gets media, duration and size, publishable, cache invalidated) |
| AV1 (SVT-AV1) on the `video_av1` queue, added to the master playlist | Tested | pytest |
| Audio: AAC stereo 64/128 kbps, two-pass EBU R128 to −16 LUFS, extra tracks as alternate renditions with BCP 47 tags, one default | Tested | pytest (two tracks, en/yo, each measured ≈ −16 LUFS on the output) |
| Poster frames, thumbnail sprite with WebVTT | Tested | pytest |
| Recovery: done renditions kept, running ones redone, per-stage lock, retry of failed renditions only, `video.recover` beat task for lost machines | Tested | pytest (failed rendition retried alone; crashed rendition redone; busy lock; stalled job requeued) |
| Encoder transactions retried on Postgres deadlock / serialization failure (bounded, logged); deadlock stress test of many renditions of 4 jobs finishing at once, 3 rounds in the suite and 20 in a CI step; H.264 720p on 4 CPUs (D-072) | Tested | pytest `test_retry.py` (a real deadlock recognised and re-run), `test_video_stress.py` (fails against the old lock order) |
| Parallel renditions (one task each; H.264 1080p on its own queue with up to 8 CPUs); published once posters, audio and H.264 ≤ 720p are done, 1080p then AV1 added to the master playlist (D-072) | Tested | pytest `test_video_encode.py` (renditions run concurrently; publish before 1080p; HD CPUs; queues); Vitest `studio.test.ts` |
| Studio processing view: steps plus each rendition's progress, size and bitrate; mock follows the same contract | Tested | Vitest `studio.test.ts`; Playwright `studio.spec.ts`, `live-uploads.spec.ts` (real encode of the uploaded file) |
| `app.cli encode-report` (encode time, sizes, GB/h per quality) and `app.cli storage-check` (multipart checksum flow against R2) | Tested | 1080p measurement run (report); `storage-check` 14/14 against MinIO, pytest `test_storage_check.py`; not yet run against R2 (no bucket) |
| Auto subtitles at ingest | Tested | See Increment 7b |
| Not deployed | NS | No R2 bucket or encode worker host yet |

## Increment 7b: auto subtitles

| Feature | Status | Evidence |
| --- | --- | --- |
| Migration 0007: `subtitle_tracks` (origin, audio track, language, label, status, progress, cues, version, engine, review, error); reserved `subtitles` job stage dropped | Tested | pytest `test_migrations.py` (upgrade/downgrade, no model drift) |
| faster-whisper 1.2.1 in the sandbox image `:3`, models pinned to Hugging Face revisions with SHA-256 checked at build, no network at run time; model size chosen by setting | Tested | pytest `test_subtitles_pipeline.py` (real sandbox, Whisper tiny on espeak-ng speech; "not in this image") |
| `integrations/stt` provider interface; strict transcript validation; cues built by the worker (line length, cue length, pauses) | Tested | pytest `test_subtitles_units.py` (37) |
| Tracks planned per audio track when the renditions are queued, run on the `subtitles` queue beside the encode, recovered after a lost worker; Pidgin as English, Igbo skipped, `und` detected | Tested | pytest `test_subtitles_pipeline.py`, `test_video_encode.py`, `test_video_stress.py` (concurrent transcriptions with encodes) |
| Studio API: list, read, save with version check, approve, withdraw, retry, upload `.srt`/`.vtt`, delete uploads; Makers only, audit-logged, rate-limited; immutable VTT per ready version | Tested | pytest `test_subtitles_api.py` (12), `test_contract.py` |
| Studio Subtitles tab (track list, review editor, upload) and processing view line; mock with the same contract; live behind `NEXT_PUBLIC_API_LIVE_AREAS=subtitles` | Tested | Vitest `studio.test.ts`, `live-areas.test.ts`; Playwright `studio.spec.ts` (mock), `live-uploads.spec.ts` (real upload → auto draft → creator upload) |
| Serving ready subtitles to viewers | NS | Increment 8 (playback) |
| On-demand machine translation | NS | After Increment 8 |
| Not deployed | NS | No worker host yet |

## Increment 8: playback

| Feature | Status | Evidence |
| --- | --- | --- |
| `stt-eval` (WER per language per installed model) and `stt-eval-sample` (FLEURS, CC BY 4.0); results in `docs/STT_EVAL.md` | Tested | pytest `test_stt_eval.py`; a 40-clip run against the real sandbox (tiny, base, small) |
| Path tokens scoped to title + asset, `kid:secret` key rotation, dev keys refused when deployed | Tested | pytest `test_playback_api.py`, `test_config.py`; shared test vector |
| Media edge: Cloudflare Worker over R2 and Node server over MinIO, same rules (scope, expiry, types, ranges, CORS, caching) | Tested (Node server) | `node --test infra/media-edge` (7, against live MinIO); live e2e plays through it. Worker: not deployed |
| Playback authorisation = catalogue availability + DRM refusal + profile + guest/verified/closing account + published cut; re-checked every heartbeat | Tested | pytest `test_playback_api.py` (allow and deny for each) |
| Silent token renewal mid-film (heartbeats, and renew-and-repeat on a refused request) | Tested | Playwright `live-playback.spec.ts` (edge refuses a segment mid-film; one heartbeat, the same session, playback carries on) |
| First frame under 2 s on Fast 4G (cold) | Tested | `live-playback.spec.ts` on CI: median 1.45 s of 5 (gated); Slow 4G median 6.0 s (reported) |
| Data modes from video + audio bitrates; Data Saver ≤ 360p | Tested | Vitest `player.test.ts`, `playback.test.ts`; pytest ladder costs |
| Resume across devices; Continue watching | Tested | `live-playback.spec.ts` (second device resumes and shows Continue watching) |
| Ready subtitles served (uploads official, approved auto reviewed); language remembered per profile | Tested | pytest; `live-playback.spec.ts` (a creator's file shown, then on by default on the second device) |
| Stream limit (default 2) with the devices named; a beacon frees the screen on leaving | Tested | pytest (limit, stale screens, beacon `text/plain` end); `live-playback.spec.ts` (third screen told, plays once one leaves) |
| QoE batches (startup, rebuffering, bitrate, errors) stored per session | Tested | pytest `test_playback_api.py`, migration 0008 in `test_migrations.py` |
| Studio QoE dashboard | NS | Data stored for it; later increment |
| On-demand subtitle translation | NS | No provider yet; mock only |
| Not deployed | NS | No edge domain or Worker yet (RUNBOOK) |

### Increment 8 follow-ups (D-076)

| Feature | Status | Evidence |
| --- | --- | --- |
| Auto drafts off for Yorùbá and Hausa, on for English and Pidgin (`STT_AUTO_DRAFT_OFF`); Studio "Upload subtitles for this language" | Tested | pytest `test_subtitles_pipeline.py`, `test_subtitles_units.py`; Vitest `studio.test.ts`; Playwright `studio.spec.ts` (desktop, mobile) |
| 240p start on slow or 3G hints (also a 4G link measuring under 2 Mb/s or 250 ms) | Tested | Vitest `playback.test.ts`; CI Slow 4G first frame median 4.71 s, was 6.0 s (D-076) |
| First H.264 segment of every rung 2 s, then 4 s, aligned | Tested | pytest `test_video_encode.py` (real sandbox: keyframes at 0, 2, 6 s, both rungs equal), `test_video_plan.py` |
| AV1 ladder 2 s first segment | NS | SVT-AV1 in FFmpeg 6.1 ignores forced keyframes (D-076) |
| Paused 20 min (configurable) frees the screen; play re-claims it or shows the limit message | Tested | pytest `test_playback_api.py`; Vitest `playbackSession.test.tsx` |
| Scheduled episode uploads and playback | NS | Increment 9b (D-076) |

## Increment 9: Movie Circles and reactions (D-077)

Live area `circles` (`NEXT_PUBLIC_API_LIVE_AREAS=…,circles`); the mock keeps the same rules.

| Feature | Status | Evidence |
| --- | --- | --- |
| Comments by film time; window never past the viewer's position; hidden-later count; Show all and After the credits only after finishing (progress ≥ 90 % or "I've finished") | Tested | pytest `test_circles_api.py`; Vitest `circles.test.ts` |
| Private / Anonymous / Public; opaque author ids; guests and unverified accounts read only; availability and age rules | Tested | pytest `test_circles_api.py` (allow and deny) |
| Filters: links, repeats, mentions, profanity and slurs (folding, leetspeak, spacing, masking), extra words; duplicates within 10 min | Tested | pytest `test_circles_api.py` |
| Slow mode, hourly comment limit, reaction/report/block/read/poll limits | Tested | pytest `test_circles_api.py` |
| Report (held after 3 reporters), block and unblock, blocked list in Settings | Tested | pytest; Vitest `circles.test.ts` |
| Kids profiles: circles off by default; per-profile switch | Tested | pytest; Vitest `circles.test.ts` |
| Studio moderation: reported / held / hidden queue, hide, restore, dismiss, pause posting, lift; audit-logged; moderator role required | Tested | pytest `test_circles_api.py`; Vitest `circles.test.ts` (mock, role denial) |
| WebSocket gateway over Redis Streams + pub/sub: per-viewer position and block filtering, backfill on reconnect, resync after trimming, Data Saver batches, origin check, frame limits | Tested | pytest `test_realtime_gateway.py` (real uvicorn + websockets) |
| Client: backoff, backfill from last id, batch unwrap, polling after 3 failed connects or on 2G, stops when a socket opens | Tested | Vitest `circles.test.ts` |
| Reaction heat bar and peaks, watching now, Moments happening now from real data | Tested | pytest `test_circles_api.py` |
| 1,000 concurrent viewers on one title: message latency p95 | Tested (local) | `infra/loadtest/circles_ws.py`: 120,000 / 120,000 delivered, p95 115 ms at 2 comments/s (D-077 item 16) |
| Comment translation; per-title slow mode; circle activity dashboard | NS | Later increments |
| Scheduled episode uploads and playback (episodes' circles) | NS | Increment 9b |

## Phase B exit criteria

| Criterion | Status |
| --- | --- |
| Redis-cached catalogue, browse and search, keyed by query + territory + age ceiling, with explicit invalidation; p95 ≤ 200 ms under k6 | Tested (local k6, 60 and 150 req/s, every endpoint p95 ≤ 34 ms; CI job `e2e-live` runs k6 at 60 req/s) |
| Full 240p–1080p H.264 HLS ladder from the Studio upload pipeline; AV1 ladder on the low-priority queue | Tested (local: pytest real-sandbox encodes, 1080p measurement run, live e2e upload → encode; not deployed) |
| Auto subtitles generated at ingest | Tested (local: pytest with the real sandbox and Whisper tiny on synthetic speech, live e2e upload → auto draft; CI runs both; not deployed) |
| Temporary /watch 300 ms TBT cap removed once the real API is in; /watch ≤ 200 ms TBT on CI (D-061) | Tested: cap removed from `lighthouserc.json`; CI median 138 ms (7 runs, 127–180) on eaa0108 (D-075) |
| Mock transport removed from production builds | Not started |

/watch TBT (D-061): done in Increment 8 (D-075); none of the fallback hydration work was needed.
