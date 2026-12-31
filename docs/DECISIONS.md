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

## D-007 Initial-JS budget: 200 KB gzipped until the end of Increment 3, then ≤ 150 KB (owner, 2026-12-22)

**Owner decision:** keep the 200 KB gzipped first-route cap (`pnpm check:bundle`, lazy chunks excluded) until Increment 3 ends. Before Phase B, the first route must be ≤ 150 KB gzipped. The Increment 3 report lists the biggest chunks on `/home` and a plan to load Framer Motion and the 3D code after first paint.
**Correction (2026-12-22):** an earlier version of this entry claimed a bare Next 16 + React 19 page already loads 171.9 KB gzipped, which would have made 150 KB unreachable. That figure was wrong: `scripts/check-bundle.mjs` counted Next's `noModule` polyfill script (38.6 KB gzipped), which modern browsers never download. With the script fixed, the app shell measured 154.4 KB and a bare Next page about 133 KB. 150 KB is therefore reachable by moving app code (Framer Motion, the 3D kit, TanStack Query) off first paint; the plan is in the Increment 3 report.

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

## D-019 libVLC licence finding; Android player defaults to Media3/ExoPlayer (owner, 2026-12-22)

**Not blocking now.** The native app comes after the web MVP.
**What was found** (full evidence in `docs/THIRD_PARTY.md`, "Licence finding"):

- **Package:** `org.videolan.android:libvlc-all:3.7.8` from Maven Central (newest stable on 2026-12-21). Its POM declares LGPL-2.1, and the libVLC core source is LGPL-2.1-or-later (`COPYING.LIB` in `videolan/vlc` 3.0.x).
- **Method:** the AAR was downloaded and `jni/<abi>/libvlc.so` was extracted for all four ABIs. All plugins are linked statically into that one library. `strings` on `arm64-v8a/libvlc.so` showed module names and symbols of four components whose upstream licences are GPL, not LGPL:
  - x264: `encoder (x264)`, `x264 - core` (GPL-2.0-or-later);
  - libdvdnav/libdvdread: `DVDnav Input`, `dvdnav_open`, `DVDRead Input` (GPL-2.0-or-later);
  - libzvbi: `VBI and Teletext decoder`, `vbi_decoder_new` (mostly GPL-2.0-or-later);
  - FFmpeg libpostproc: `Video post processing filter`, `pp_postprocess` (GPL-2.0-or-later).
    This matches the upstream README's warning that VLC is effectively GPL on some platforms because of its dependencies.
- **Consequence if a lawyer confirms:** a proprietary app distributing this `libvlc.so` distributes a GPL-covered combined work. The native spec's premise ("LGPL allows a proprietary app that links it") does not hold for `libvlc-all` as published.
- **Not established:** whether those modules can be reached at runtime (that does not change the licence of the distributed binary), and whether VideoLAN publishes an LGPL-only Android artifact (none found on Maven Central).
  **Decision:**

1. The Android app defaults to **AndroidX Media3/ExoPlayer** (Apache-2.0). It covers HLS, AV1 (device decoders or the extension), Widevine and offline downloads.
2. libVLC is used only if an **LGPL-only build** is verified. That means building unmodified VLC 3.0.x source with GPL contribs and modules disabled. A licence scan of the resulting `.so` must show no GPL components, and the exact source revision and build script must be recorded.
3. No Android build containing `libvlc-all` is distributed outside the team.

**For legal review:** the questions are (a) whether the four components above make the distributed binary GPL-covered, and (b) whether a configuration-only LGPL build satisfies the LGPL's source and relinking obligations as described in `docs/NATIVE_LIBVLC.md`.

## D-020 Artwork uses `<picture>`, not `next/image`

The art is pre-encoded at build time as AVIF and WebP at 1x/2x/3x. `next/image` would re-encode it on the server per request and cannot offer two pre-made formats, so `ArtImage` renders `<picture>` with AVIF and WebP `srcset`s, explicit `width`/`height` (no layout shift), `fetchpriority="high"` for the LCP image only, and a palette-gradient fallback. Layered SVGs are plain `<img>`: they are resolution independent. Image errors that fire before hydration are caught by a ref check (`useBrokenImage`).

## D-021 Component gallery gating

`/dev/gallery` renders when `NODE_ENV` is not `production`, or when `ENABLE_DEV_GALLERY=1` is set at runtime (read per request, so the same build serves both). Playwright's server sets it to test the kit against the production build. The page is `noindex`. Production deployments must not set the variable.

## D-022 Art export runs before `dev` and `build`

`scripts/export-art.mjs` writes the art into `public/art/` (git-ignored) and skips titles whose content hash is unchanged. Encoding uses `sharp` (AVIF q50 effort 3, WebP q72). When the catalogue moves to the database (Increment 5), artwork will be generated per title on upload or publish and stored in object storage; this script then only serves the seed data.

## D-023 React Three Fiber without drei

Both WebGL scenes need only a canvas, a few meshes and custom shaders, which plain R3F + three cover. drei would add a large dependency for no feature we use. Revisit if a scene needs drei helpers.

## D-024 `lib/art` runs under Node's type stripping

The export script imports `lib/art/*.ts` directly with Node 22's built-in type stripping (no build step). That needs `.ts` extensions in import specifiers, `import type` for types, and no path aliases inside `lib/art`. `tsconfig.json` sets `allowImportingTsExtensions` for this.

## D-025 Data Saver implies reduced motion

Spec 5.5 lists the same restrictions for both (no tilt, particles, auto-rotate, autoplay). `useMotionPolicy` treats an effective Data Saver (the setting, or Auto with the browser's `saveData` / 2G hint) as reduced motion, and also serves only the smallest raster.

## D-026 WebGL gate treats unreported memory as capable

`navigator.deviceMemory` exists only in Chromium. Safari and Firefox do not report it, so a missing value passes the memory check when the CPU check (≥ 4 cores) and WebGL2 pass. Reduced motion and Data Saver still turn WebGL off everywhere.

## D-027 Idle sway runs in CSS

The touch hero's idle sway is a CSS animation on a wrapper (compositor thread), not a JavaScript spring loop. On the simulated mobile profile this cut main-thread script time by about two thirds.

## D-029 Party code format: `GLOW-XXXX-XXXX` (owner, 2026-12-22)

Codes have 8 random characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, a 31-character alphabet without 0/O/1/I/L. That gives 31^8 ≈ 8.5 × 10^11 codes. Generation uses rejection sampling so every character is equally likely. `lib/party/code.ts` normalises input (case, spaces, dashes, optional prefix) and rejects look-alikes rather than guessing them; this gives instant inline feedback only. Validity, expiry, hashing, rate limiting and lockout are server-side (Increment 10). The backend will use the same alphabet.

## D-028 Mock API runs in-process, not in a service worker

`NEXT_PUBLIC_API_MODE=mock` (the default) makes `lib/api/client.ts` lazily import `mocks/transport.ts`, which resolves each request against the MSW handlers with `getResponse(handlers, request)`. No service worker is registered, so the mock works the same on the server (SSR, ISR) and in the browser, and it cannot clash with the PWA's service worker. Requests still go through the real client code path: URL building, timeouts, error parsing and retries. `NEXT_PUBLIC_API_MODE=live` sends the same requests to `NEXT_PUBLIC_API_URL`. A handler that throws becomes `500 INTERNAL_ERROR`; an unmatched route becomes `404 NOT_FOUND`.
Revisit: when the backend serves these endpoints (Increment 5), the handlers stay as the contract fixture for tests.

## D-030 Device-local watchlist and recent searches

Until accounts exist (Increment 4), My list and recent searches live on the device (zustand `persist`, keys `afterglow:watchlist` and `afterglow:recent-searches`). Hydration is skipped on the server and run once on the client; stored data is validated on load, and anything malformed is dropped rather than trusted. This is also the guest behaviour required by spec 8.2, and the data the guest → account merge will upload.

## D-031 Home first-load performance rules

Measured on `/home` (Lighthouse mobile, 5 runs) while building Increment 3:

- **No `loading.tsx` on `/home`.** A route-level loading boundary streamed the hero inside a hidden Suspense segment, so the hero image could not paint until hydration finished; LCP was about 3.4 s. Without it the hero is in the first HTML and LCP is about 0.9 s.
- **Compact props for client components.** The home page sends a `HomeData` view model (`lib/home.ts`: six fields per card) instead of full title objects, which halved the HTML and its inline RSC payload (130 KB → 84 KB).
- **Below the fold renders on approach.** Moments and the curated rows render static placeholders of identical height and mount when within 200 px of the viewport (`DeferredSection`, in a transition). The Top 10 coverflow mounts only the items within four places of the centre, with the side posters one task after the centred one.
- **No layout shift from the hero.** Every slide's copy is stacked, hidden and inert, in one grid cell, so the copy block is always as tall as the tallest slide.
- **Decorative extras wait for idle.** Hero particles and rising reactions start after `load` and `requestIdleCallback` (`useAfterIdle`), never during hydration.
- **Scoped subscriptions.** The watchlist subscription lives in the hero wrapper, not in `HomeView`, so loading the device watchlist does not re-render every row. The hero copy is memoised.
- **Below-the-fold placeholders do not shimmer.** The shimmer animates `background-position`, which repaints on the main thread.

## D-032 Mood chips link to Discover until Glow exists

The Home mood panel ("How do you want to feel tonight?") links to `/discover?mood=<slug>`, which filters the catalogue by mood. When Glow lands (Increment 13) the chips will open Glow with the mood preselected.

## D-033 Preview deployments on Vercel; gallery is preview-only

Owner request (2026-12-22): a public URL per push, for testing on Android phones. Vercel's Git integration gives a preview URL for every pushed commit, builds Next.js without extra infrastructure, and runs the mock API in the app. `frontend/vercel.json` pins the framework, the install (`pnpm install --frozen-lockfile`) and the build (`pnpm build`, which exports the procedural art first). The owner connects the account; steps are in RUNBOOK → Preview deployments.
`/dev/gallery` is served on previews that set `ENABLE_DEV_GALLERY=1`, and never on a production deployment: `lib/dev.ts` refuses it when `VERCEL_ENV=production` or `DEPLOY_ENV=production`, whatever the flag says.
Revisit: when the backend exists, previews point `NEXT_PUBLIC_API_URL` at a staging API.

## D-034 CI prints its Lighthouse medians

`scripts/lighthouse-summary.mjs` runs after the Lighthouse step. It prints the 5-run medians to the job log and the GitHub job summary, so the numbers can be read from the log without downloading the report artifact. The artifact (`frontend-reports`, which now includes the hidden `.lighthouseci` folder) keeps the full reports.

## D-035 Framer Motion and the 3D kit stay off Home's first paint

Owner decision (2026-12-22): first-route JS ≤ 150 KB gzipped, reached by lazy-loading, without cutting features.

- **Motion islands.** Root providers no longer hold `LazyMotion`/`MotionConfig`. Every tree that renders `m.*` sits inside `components/motion/MotionRoot` (same settings: reduced motion honoured, features loaded once, asynchronously). Browse, Search, My list, the title page and modal, the gallery and each lazy Home section are islands.
- **Bottom nav without Framer.** The active-tab indicator is one element moved with a CSS `transform` transition (none with reduced motion), instead of a `layoutId` animation.
- **Home's lower sections are lazy.** Top 10, Moments and the curated rows render from `components/home/HomeRows.tsx`, loaded with `React.lazy` as each `DeferredSection` nears the viewport, so cards, the coverflow and Framer load then.
- **Hero: static first paint, interactive after load.** `HeroStatic` renders the markup `HeroStage` renders at rest, from plain elements and the shared framer-free parts (`hero-parts.tsx`, `poster-parts.tsx`). A unit test (`tests/hero-static.test.tsx`) requires the two heroes' server HTML to be byte-identical. After `load`, `HomeHero` loads `HeroStage` and the animation features together and mounts them invisible and inert over the static hero. Once every image in it has decoded, one commit removes the static hero and shows the interactive one by changing only its wrapper's class, so nothing remounts at the visible moment. A slide picked, a pause pressed, keyboard focus and scroll parallax carry over. If the chunk fails (offline), the static hero stays and works, just without motion.
- **Why not `React.lazy` around the hero.** Tried first. React's server renderer outlines any completed Suspense boundary over 500 bytes once the shell plus the boundary passes its 12,800-byte chunk size (`progressiveChunkSize`; Next does not expose it). The outlined boundary is sent as a hidden segment and revealed by script, which moved LCP from about 0.9 s to 2.4 s (the same mechanism as the `loading.tsx` regression in D-031). The hero must stay out of Suspense boundaries.
- **Checked by** `e2e/hero-swap.timing.spec.ts`, on desktop and Pixel 7 contexts with a 4× CPU slowdown (Lighthouse's mobile factor). The swap must happen within 1 s of `load`; every hero image, the title and the poster plane must keep the same art and box; every image must be decoded at the swap; and CLS must be 0. On desktop, pointer tilt must answer within 1 s of `load`. Touch devices have no hover tilt (spec 5.1), so there the check is the swap. Timing specs (`*.timing.spec.ts`) run in their own Playwright project, after the others and one at a time, because tests running in parallel on a 4-core runner slowed the measured swap to about 1.1–1.3 s.

- **Home's static parts are server components.** `HomeView` is a server component; the headings, mood panel and section placeholders are server-rendered and passed to small client wrappers (`HomeLazy.tsx`). `TitleRow` is plain markup with a client island for its scroll buttons only.
- **Slimmer helpers.** The WebGL and hardware probes (`useWebGLCapable`, `lib/capabilities`) are apart from the motion policy, which reads only the network hints (`lib/network`). The animation-feature loader (`lib/motion-loader`) is apart from `MotionRoot`, so starting the download does not bundle Framer. Poster hover actions, reaction meter and progress (`poster-extras.tsx`) are apart from the parts the static hero uses.
- **Result (gzip, `/home` first route):** 188.4 KB before → 188.0 (motion islands) → 161.1 (hero and 3D kit after load) → 157.4 (server components) → 155.5 (slimmer helpers). Next.js and React account for about 135 KB of that, and the app for about 20 KB. Short of the 150 KB target by 5.5 KB; what is left is first-paint code: the static hero and its poster parts (about 6 KB), the nav and icons (about 2.5 KB), error and empty states (about 1.5 KB). Turbopack already drops the unused art renderer and palette code. Closing the gap needs an owner decision, recorded in the Increment 3 report.

## D-036 CI warms the server before Lighthouse

Owner decision (2026-12-22). Lighthouse CI starts the server with `scripts/start-warm.mjs`, which runs `next start`, waits for it to answer, requests `/home` three times and only then prints the ready line (`Server warmed`) that `lighthouserc.json` waits for. It was meant to remove the cold first run that skewed CI (one run in five with TBT 2145 ms and LCP 2.1 s). First CI result with it: that run's TBT fell to 949 ms, but it is still the outlier, so most of the remaining cost is Chrome's own cold start, not the server's. The 5-run median is unaffected. Owner decision (2026-12-23): CI now also does one throwaway Lighthouse run (`lhci collect --numberOfRuns=1`, report deleted) before the 5 measured runs, so Chrome's and Lighthouse's own cold start lands on a run nobody counts. The server's own `Ready` line is relabelled `Started`, so Lighthouse cannot start early.

## D-037 `/home` first-route budget: hard cap 156 KB gzipped

Owner decision (2026-12-23). After D-035, `/home` ships 155.5 KB gzipped on first load. The owner accepts this and keeps the static first-paint hero. `scripts/check-bundle.mjs` enforces a hard cap of **156 KB gzipped on `/home`**; CI fails above it. **Any future increase on `/home` must be justified in this file before the cap is raised.** Every other route keeps the D-007 budget: 200 KB until the end of Increment 3, then 150 KB before Phase B starts (owner confirmed 2026-12-23; they measure 188.9–190.3 KB today). CLAUDE.md section 6 states the same. The remaining Increment 3 slices finish page work, not bundle tuning, unless a page breaks its budget.

## D-038 The player on mock data (slice 3b)

- **Original sample media, committed.** Until uploads exist (Increments 6–8), every title plays one 60 s stream made by `frontend/scripts/make-sample-media.mjs` from this repository's own procedural artwork, text set in Inter (OFL), a synthesised chord, and subtitles written for it. It has labelled intro (0–8 s), recap (8–16 s), scene and credits (50 s) sections, so the markers can be checked by eye. Output in `public/media` (8.4 MB, committed, so builds and previews need no FFmpeg): an H.264 baseline ladder 240p–720p with AAC, an AV1 (SVT-AV1) ladder 360p–1080p with Opus, fMP4 HLS in 4 s aligned segments, capped CRF per rung, a seek-preview sprite, five WebVTT tracks and a 15 s silent trailer. The H.264 ladder stops at 720p only to keep the repository small; real titles get the full ladder from the pipeline. The script measures each rung's real average bitrate and writes it, with the markers, to `mocks/data/sample-media.ts`, which the mock API serves. ffmpeg writes no `CODECS` for AV1 variants, so the script probes each rung and adds them.
- **Playback contract.** `GET /api/v1/playback/{title}?episode_id=` returns a `PlaybackSession`: both ladders (signed URL placeholders with an `expires` mark, 15 min), measured renditions, markers, the thumbnail sprite, subtitle tracks with their source (official / reviewed / auto), languages that can be translated on request, audio tracks, and the episode and next episode. `GET /api/v1/playback/{title}/subtitles/{lang}` starts or reports a translation (`preparing` with `retry_after_sec`, then `ready`); once ready it is listed for everyone. Errors: `GUEST_NOT_ALLOWED` (401), `EPISODE_NOT_FOUND` (404), `SUBTITLE_LANGUAGE_UNAVAILABLE` (422). Until the auth slice, every mock caller is a guest, so only titles with the `guest_playback_allowed` licence flag play (19 of 43); the others show the sign-up state, exactly as the real API will answer a guest.
- **Ladder choice.** AV1 only where `MediaCapabilities.decodingInfo` reports smooth and power-efficient decoding and Media Source accepts both the video and audio codecs; otherwise H.264 (spec 7.2). hls.js (full build: the light build lacks alternate audio) is imported only when the player or a trailer attaches, so it is in no route's first-load JS. Browsers without Media Source but with native HLS (older iPhones) get the H.264 ladder through the video element; there the data mode cannot cap quality, and the menu says so.
- **Data modes in the player** cap hls.js's level (Saver 360p, Standard 720p, High 1080p, Best/Auto uncapped; Auto drops to 360p on the browser's Data Saver hint). The menu shows "up to N GB/h" per mode from the measured average bitrate of the highest rendition the mode allows. ABR starts conservatively (400 kbps estimate). The choice is the app-wide data mode preference.
- **Recovery.** Fatal network errors retry with backoff (1, 2, 4, 8 s), waiting for the browser to come back online first; manifest failures reload the manifest, others resume fragment loading. A 401/403 or an expired session asks the page to re-authorize, and playback resumes at the same position. Media errors are recovered twice (the second time with an audio codec swap). After that, a Retry button keeps the position.
- **Progress is device-local for now** (`lib/store/progress.ts`, like the guest watchlist, spec 8.2): saved every 5 s while playing, on pause, on page hide and on leaving. Reaching the credits marker (or 95% without one) counts as finished; a finished episode hands over to the next. Resume skips positions under 10 s. With accounts (Increment 4) this merges into server `watch_progress`.
- **Home's personal rows** (Continue watching, Because you watched) load lazily and only on a device with saved progress. A small pre-paint script (`lib/home-personal.ts`, the same function the client calls after hydration) marks `<html>` so the rows' placeholders reserve their space before first paint: returning viewers get no shift, first visits get no placeholders and no extra download. `<html>` carries `suppressHydrationWarning` for those attributes only. Cost on `/home`: 155.5 → 155.9 KB gzipped, within the D-037 cap of 156 KB; this is the justification D-037 asks for.
- **Trailer preview** on the title page and modal: muted autoplay while on screen, only outside Data Saver and reduced motion; one at a time.
- **Routing fix.** Next 16.5's strict route matching counted the `(app)/@modal/[...catchAll]` slot page as matching every URL, so pages outside the app shell had an incomplete slot set and returned 404 under `next dev` (`/no-connection` already did; production builds served it). The catch-all is gone: `TitleModal` now renders only while the URL is its title's, which is what the catch-all achieved (an e2e test checks that leaving the modal by a link closes it). Full-screen pages live in the `(bare)` route group.
- **Not in this slice (later slices, not in the code):** Movie Circle button with live count and reactions (Circles slice), Clip button (Clips slice), Food button (Parties slice, feature-flagged), Download, Rate and Watch party on the title page (their slices), the profile name in "Continue watching for {name}" (auth slice).

## D-039 Accounts, profiles and the guest merge on mock data (auth slice)

- **Mock accounts live in the browser.** The mock API runs in-process (D-028), so its account "server" (`mocks/data/accounts.ts`) keeps users, the device's session, profiles, email tokens and each profile's library in this browser's localStorage. Server-rendered pages therefore always see a guest in mock mode; rules that depend on the viewer are enforced where the client calls the API (playback, library, profiles). The real backend (Increment 4) replaces this with Argon2 hashes, httpOnly session cookies with CSRF protection, Redis rate limits and real email, behind the same contract (`docs/API.md`).
- **Rules the mock enforces, as the API will:** validation (email; name; password 8–128 characters with letters and a number); one account per email (`EMAIL_TAKEN`); the same answer for an unknown email and a wrong password (`INVALID_CREDENTIALS`, no account enumeration); lockout after 5 failed sign-ins in 15 minutes (`RATE_LIMITED`); forgot-password always answers "sent" and emails real accounts only; verify (24 h) and reset (1 h) tokens work once (`TOKEN_INVALID`); a reset signs out every session; up to 5 profiles, never fewer than 1 (`PROFILE_LIMIT`, `LAST_PROFILE`); profile and library calls need a session (`UNAUTHENTICATED`) and a chosen profile (`PROFILE_REQUIRED`). The mock stores a salted SHA-256 of the password, never the password; that stands in for Argon2 only because the mock has no server.
- **Who's watching.** A new account gets one profile, already chosen. With two or more, sign-in leads to `/profiles`. Kids profiles have an age limit of 10 (ratings "All" and "10+"); playback refuses titles above it (`AGE_RESTRICTED`). In mock mode, browse and search pages are server-rendered without the viewer, so they still list every title for a kids profile; filtering lists by profile arrives with the backend (Increment 5). "Continue as guest" signs the device out; the account keeps its profiles and library.
- **Guest → account merge (spec 8.2).** Device stores (watchlist, progress) are a cache of one owner's library: the guest's or one profile's (`afterglow:library-owner`). The first time a profile takes over a device that holds guest data, the client sends it to `POST /me/merge-guest` with an `Idempotency-Key` kept until the merge succeeds, so a retry merges once. The merge is lossless: every watchlist title is kept with its earliest "added" time, and per title the newer progress wins while episode positions from both are kept. After that the device mirrors the profile: changes are pushed as they happen (debounced; retried when back online), and signing out empties the device back to a guest library.
- **Signed-in shell without client code.** `lib/session-hint.ts` keeps a display-only hint (profile initial and avatar colour) in localStorage. A pre-paint inline script in the root layout copies it onto `<html>`, and CSS swaps "Sign in" for the avatar. The two links are server-rendered (`components/nav/AccountLinks.tsx`) and passed into the client top bar, so they add nothing to the client bundle. Before that, the links inside `TopNav` put `/home` at 156.1 KB, over the D-037 cap. Now `/home` measures 155.976 KB gzipped, within the cap, with 24 bytes to spare; the next change that adds to `/home` needs a trim or an owner decision. Account sync is imported lazily, and only on pages with a signed-in hint.
- **Email in mock mode.** There is no mail server, so the verify and reset pages show a clearly labelled "Preview inbox" with the emails the account would have received (`GET /api/v1/dev/outbox`, mock only, never part of the real API). Unverified accounts can browse and watch; features that send email or invites check verification when they are built.
- **Google sign-in.** With the live API the button goes to `/api/v1/auth/google/start` (Increment 4). Mock mode has no Google, so `/auth/google` says so and asks for the name and email Google would share. A Google sign-in with the email of an existing account links the two and marks the email verified. No Google logo is used until the real integration follows Google's branding rules.
- **Forms** use React Hook Form with Zod schemas that mirror the API's checks (`lib/auth/schemas.ts`); the API validates again and its field errors are shown on the matching fields. Post-sign-in redirects only follow same-site paths (`lib/auth/redirect.ts`, open-redirect safe).

## D-040 Profile and settings (settings slice)

- **Two kinds of settings.** _Device settings_ apply to this browser, for guests too: data mode and motion (`lib/store/preferences`, already used by Home's first paint), plus a new store, `lib/store/settings`, for next-episode autoplay, preview autoplay, default subtitle language, subtitle size and background, and app language. The new store is separate so Home does not load it (D-037: Home has 24 bytes of headroom). _Account settings_ live on the account and follow the user: notifications per category × channel, quiet hours, and privacy (`GET/PUT /api/v1/me/settings`). A profile's data mode is also saved on the profile, so the next device it takes over starts with it.
- **Defaults are private.** Movie Circles: Private (spec 8.8): your comments are kept as notes only you see, until you choose Anonymous or Public. Viewing history: only you (spec 13). Watch party invites: from people you follow, a default chosen so strangers cannot invite you. Choose "Anyone with an account" or "Nobody"; with "Nobody", a party code still works. Quiet hours start off (22:00–07:00), and switching them on adopts this device's time zone. Notifications start with in-app and push on and email on for party invites only; "Picked for you" is opt-in and email-only. Account emails (verification, password, new sign-in) cannot be switched off.
- **Push.** Turning on a push toggle asks the browser for permission. If permission is refused or push is unsupported, the page says so, and in-app notifications still arrive. The setting is stored now; sending web push arrives with the notifications slice and Increment 12.
- **Subtitles.** The player turns on the default language when the title has it, and choosing subtitles in the player (menu or the C key) updates the default, so the next title starts the same way. Size and background apply to the player's own caption renderer, and Settings shows a live preview. "Larger subtitles" under Accessibility is the same setting.
- **Autoplay.** With next-episode autoplay off, the card still appears at the credits but waits ("Autoplay is off"). With preview autoplay off, trailers wait for Play, as they already do in Data Saver and with reduced motion.
- **App language.** English, Yorùbá, Hausa and Igbo can be chosen and are saved, but the screens are English-only until translations exist; the page says so.
- **Account management.** Change password (needs the current one; Google-only accounts are sent to "Forgot password" to set one). Signed-in devices: the mock serves one browser, so it lists this device, labelled by browser and OS only. Sign out, sign out everywhere, download your data (JSON: account, profiles, libraries, settings; never password material), and delete the account. Deleting needs the account email typed, plus the password when there is one; it removes everything, and the email can sign up again.
- **Bundle.** The account sections hold the forms (React Hook Form + Zod, about 40 KB gzipped), so Settings loads them lazily, and only for a signed-in viewer. `/settings` first load: 154.2 KB gzipped (it measured 202.6 KB, over the 200 KB interim budget, before that). The account pages (`/login`, `/signup`, `/profiles`) carry the forms on first load, at 191–194 KB. Getting them under 150 KB for Phase B probably means `zod/mini` or lazy form validation; that is part of the bundle pass before Phase B.

## D-041 `/home` hard cap raised to 160 KB gzipped

Owner decision (2026-12-23). The `/home` hard cap rises from 156 KB (D-037) to **160 KB gzipped**. Reason: the measured speed is well inside budget (CI Lighthouse on the mobile profile: LCP 919 ms, TBT 30–78 ms, CLS 0, Performance 1.00), and code was being restructured only to save bytes on `/home`. That stops. `scripts/check-bundle.mjs` enforces the new cap, and CLAUDE.md section 6 says the same. Any future increase still needs a reason recorded here first. Other routes keep D-007: 200 KB until the end of Increment 3, ≤ 150 KB before Phase B.

## D-042 Watch parties and notifications on mock data (parties slice)

- **Mock social server** (`mocks/data/social.ts`, localStorage key `afterglow:mock-social:v1`) with the rules the API enforces in Increment 10:
  - accounts only (401 for guests);
  - a party is visible only to its host, members, open invitees and pending requesters, and anyone else gets the same `PARTY_NOT_FOUND` as for a party that does not exist;
  - host-only controls (`PARTY_HOST_ONLY`);
  - per-viewer age check (`AGE_RESTRICTED`);
  - removed members cannot come back with the code.
- **Codes.** `GLOW-XXXX-XXXX` from `lib/party/code.ts` (rejection sampling). The mock looks codes up by a hash; the real server uses a keyed HMAC and shows the plain code to the host only. Every bad code (unknown, malformed, regenerated, ended, cancelled) gets the same `PARTY_CODE_INVALID` "Code not valid or expired." Five failures in 10 minutes lock code joins for that account (`PARTY_CODE_LOCKED`, 429), and the failures are saved before the error goes back. Join needs an `Idempotency-Key`. Hosts can lock the party (`PARTY_LOCKED`) or approve code joins (requests wait for "Let in").
- **Seeded social world.** Each preview account starts with six followed seed people and five parties placed relative to now:
  - an invite starting in 25 minutes (Home's invite banner);
  - a live party the user is in (Home's "Live now");
  - an invite for tomorrow evening;
  - an accepted party in two days;
  - last night's party, with a recap.
    The seed people's parties are _simulated_: the mock plays the host's part (sync beats every 5 s, spoiler-free chat lines and reactions), and the host loops the 60-second preview stream. That looping applies only to placeholder media.
- **Realtime.** `lib/realtime` subscribes to `party:{id}` channels with `{type, channel, …}` messages: `sync`, `chat`, `reaction`, `typing`. In mock mode a BroadcastChannel carries messages between this browser's tabs, so two tabs act as two people. In live mode it opens one WebSocket to `/api/v1/ws`, with backoff and resubscribing after a reconnect (the server side arrives in Increment 9/10).
- **Sync.** The room shares only `{position_sec, playing, updated_at}` plus the server time. Each member plays from the CDN under their own playback authorization, works out where the room is on their own clock, and seeks when more than 0.5 s off (`lib/party/sync.ts`). Without shared control, members' play, pause, seek and Skip intro are disabled; the host's actions (or anyone's with shared control) go to the room.
- **Chat.** Replies, @mentions with suggestions, a typing indicator, slow mode (one message per 1.5 s, `SLOW_MODE`), host mute (`PARTY_MUTED`) and remove.
- **Notifications** (`/notifications`, plus the bell panel on desktop): party invites with Accept / Decline, a reminder 10 minutes before (for accepted or "Remind me" parties), "Party is live", party cancelled, new episodes, mentions. Reminders and "live" are made once, when their moment comes. The in-app channel in Settings filters the list. Web push and email sending are Increment 12.
- **Not in this slice:**
  - voice and video bubbles (need the WebRTC SFU, Increment 10);
  - food ordering (provider not live; it stays out of the code until then, per spec 8.9);
  - trivia and predictions (spec says "later").
- **Bundle.** The social client (`lib/api/social.ts`) is its own module. Home gains the invite banner and "Live now" lazily and only with a signed-in hint, and the bell's panel loads on first open. `/home` is 156.7 KB gzipped, within D-041's 160 KB; the reason is the notification bell's unread count and its lazy panel (spec 8.14).

## D-043 Movie Circles and clips on mock data

- **Spoiler window.** `GET /circles/{title}?to=` returns only comments stamped at or before `to` (movie seconds), plus the count of later ones (`hidden_after`). The client asks one 5-second step ahead and shows each comment when playback reaches it, so it refetches every 5 s of playback, not on every frame; the real API reads 5-minute chunks (spec 8.8). Timestamps in the player seek; on the title page they open the player at that moment. The title page shows the circle only up to the viewer's saved position.
- **After the credits.** The thread opens at 90% watched, or with "I've finished"; the server refuses it otherwise (`CIRCLE_LOCKED`).
- **Privacy modes.** Private is the default (D-040). A Private comment is a note only its author sees: it is stored, but never returned to anyone else and never broadcast. Anonymous drops the name; Public shows the profile name.
- **Rules.** Accounts only for posting and liking (guests read). One comment every 5 s (`SLOW_MODE`), 400 characters, and a word filter (`COMMENT_FILTERED`, a stand-in for Increment 11's moderation lists). Spoiler flag with tap to reveal; one like per account. In each busy 10-second scene the most-liked comment is the "Top comment".
- **Realtime.** Channel `circle:{title_id}` carries `comment` and `reaction` messages. Reactions are sent in batches of counts every 2 s. In mock mode, simulated viewers send a reaction every few seconds; the live count is a steady figure per title.
- **Clips.** Up to 60 s, at least 3 s, never after 85% of the runtime, and only when the licence's clips flag allows it (`CLIPS_NOT_ALLOWED`; two seed titles, _The Last Glacier_ and _Basement Tapes_, now forbid clips). The rules live in `lib/clips.ts`, shared by the panel and the mock server.
  - A clip's page (`/clips/{id}`) is public, so shared links open for anyone. It shows the excerpt in a 9:16 frame with the brand mark and a deep link to the title.
  - Sharing: the system share sheet (Reels, TikTok, anything installed), WhatsApp, and copy link.
  - The mock plays the sample stream between the clip's start and end. The real server cuts the excerpt from the HLS segments into its own file and renders the 9:16 MP4 with a burned-in watermark (Increment 14). Until then there is no "download the MP4" button, and no reaction videos, live commentary or creator submissions.
- **Player.** Movie Circle (with its live count) and Clip sit in the control bar, and their panels open beside the video. Single-key shortcuts are ignored while typing in a panel.

## D-044 Community on mock data

- **Accounts only.** Guests can see the list of public groups; reading or joining a group needs an account (spec 8.2: guests cannot use groups). A private group is invisible to non-members: anyone else gets `GROUP_NOT_FOUND`, as for a group that does not exist. People join a private group only with its invite link (`/groups/join/{id}.{token}`), which owners and admins can copy or replace; a replaced link stops working.
- **Roles.** Owner, admin, member. Owners and admins remove posts and members (admins only members); only the owner changes roles or hands over ownership; the owner cannot leave without handing over.
- **Posts.** Messages, movie cards (Watch / Watch together), your clips, polls (2–6 options, one vote per account, results after voting), and debates (a hot take, Agree in red and Disagree in gold, always labelled, a live vote bar, replies split by side). Any post can carry a spoiler tag. Slow mode: one post per 1.5 s. Channel `group:{id}` carries new posts.
- **Shared group watchlist.** Watch party for the group invites every seed member of the group, who still accept the invite or use the code (spec 8.10).
- **Follows, blocks and mutes** (Community → People): blocking hides a person's posts and replies, and their party invites stop reaching you; muting folds their posts.
- **Reports** (reasons: unmarked spoiler, harassment, hate, spam, other) go to the moderation queue that Studio shows.
- **Ratings and reviews.** Ratings are 1–5 stars, one per account and title; a review needs a rating first (`RATING_REQUIRED`), can carry a spoiler flag, and joins the title's reviews list.

## D-045 Glow on mock data

> Superseded for the live API by D-087 (Glow grounded in the catalogue, 2026-12-28). The mock described here stays for mock mode and follows D-087's replies and refusals.

- **Rules-based mock.** The real companion (Increment 13) puts a language model behind `integrations/ai`, with retrieval over our catalogue only. The mock (`mocks/data/glow.ts`) reads requests with keyword rules instead:
  - the six moods;
  - regions (Nollywood, Korean, Bollywood, …);
  - time ("under 2 hours", "short");
  - language ("in Yorùbá");
  - who is watching ("four of us", "with friends", "family");
  - remembered films ("the film where…"), matched against titles and synopses.
- **Same promises as the real one:**
  - three picks, each with "why this pick";
  - only catalogue titles the profile may watch (the age limit applies; "family" also keeps picks at 12 and under);
  - off-topic requests get a short redirect;
  - instructions inside a request are never acted on;
  - 12 requests a minute per account or device (`RATE_LIMITED`).
- **Constraints.** Chips for "Under 100 min", "With friends" (with a count) and language.
- **Voice.** The browser's speech recognition, where it exists, fills the text box (the orb shows "listening"). Text always works, and turning the microphone down falls back to typing with a note.
- **Entry points.** Home's "How do you want to feel tonight?" chips now open Glow (`/glow?mood=`) instead of a filtered Discover page, and Search's empty state hands the query to Glow (`/glow?q=`). Mood results from Search still open Discover filtered by that mood.

## D-046 Offline downloads in the PWA

- **Real downloads.** The Downloads page (`/offline`, accounts only) stores every file of one rendition in Cache Storage (`afterglow-downloads`): the media playlists, init segment, segments, audio, official subtitles and the thumbnail sprite. The service worker serves `/media/*` from that cache first, ignoring the signature query, and the copy plays in an in-page player built from a single-rendition master playlist. This works with no connection, and Playwright checks it offline (desktop and Pixel 7).
- **The manager** (`lib/downloads/manager.ts`):
  - one download at a time, so pause and resume pick up file by file;
  - a lost connection waits and resumes on `online`;
  - Wi-Fi only is the default (browsers that do not report the network type cannot tell, so downloads go ahead there);
  - "Download at night" runs only inside the chosen hours, while the app is open, since a PWA cannot download in the background on every browser;
  - smart downloads queue the next episode when one is finished, and can delete what has been watched;
  - files shared between downloads are deleted only when the last download using them goes.
- **Licences** (`mocks/data/downloads.ts`): accounts only, the title's rights must allow downloads, the profile's age limit applies, at most 25 per account, and each expires after 30 days with Renew while the rights allow.
- **Sizes.** The quality picker estimates the whole title's size from the sample stream's measured bitrates. The stored files are the 60-second sample, so the storage meter shows the real (small) bytes.
- **Still to come (Increment 15).** The placeholder stream is stored unencrypted. Before real titles are offered offline, the stream must be AES-128 encrypted with keys bound to the account and device, stored outside the cache and expiring with the licence (spec 8.13). DRM titles stay out of the PWA (native Android app later, D-019).
- The service worker's version moved to v2; the downloads cache survives later versions.

## D-047 Studio on mock data

- **Routes.** `/studio` (outside the viewer app's navigation, with its own frame). The pages are:
  - overview with stats and analytics;
  - titles (creators see "Submissions") and the title editor: Details (metadata, markers, seasons and episodes), Credits, Artwork, Video, Subtitles, Rights, Publish;
  - processing;
  - collections;
  - moderation;
  - users and roles;
  - audit log;
  - system health.
- **Roles, checked in the mock on every request.**
  - Admin: everything.
  - Editor: catalogue, rights, publishing and collections.
  - Moderator: the moderation queue (the community's reports, D-044).
  - Creator: only their own submissions, editable while draft or in review; they submit for review and cannot publish or change rights.
- **No role is granted by default.** In the preview build only, Studio offers "Preview as admin / creator" so the owner can explore it. That button exists only in mock mode. The real API grants roles through an admin, with MFA for staff roles (spec 13, Increment 4).
- **Uploads** follow the production design:
  - The browser checks type (MP4, MOV, MKV, WebM), size (≤ 50 GB) and that the file opens as a video.
  - It hashes the file in 16 MB slices (SHA-256 of slice hashes, because Web Crypto has no streaming digest).
  - The API signs one URL per 8 MB part, and the browser sends parts straight to storage. In the mock, an MSW route stands in for the bucket and returns each part's ETag.
  - ETags are kept in localStorage, and choosing the same file again resumes the same session. Pause and resume work within the page.
  - Completion needs every part's ETag and an `Idempotency-Key`.
- **Processing** is simulated on a clock: probe 3 s → H.264 ladder 12 s → auto subtitles 6 s → AV1 ladder 15 s → ready. The ladder goes up to the source height (240p–1080p H.264, then AV1), with capped CRF. A title can publish once the H.264 ladder is done (spec 7). Files under 2 s fail the probe, and Retry refuses them.
- **Publishing.** It needs a rights owner, a licence that has not ended, at least one allowed territory (in allow mode) and a processed video; seed titles keep the sample stream. Scheduling needs a future time. An editor can send a title back with a note for the creator.
- **Collections.** The hero (1–5 titles) stays first; rows can be reordered. Collections hold only published titles and have optional start and end times.
- **Subtitles.** The editor starts from the auto-generated English track (the sample's) and saves a human-reviewed track with validated timings.
- **Artwork.** Generated from scene, subject and palette choices with a live SVG preview (rule 11: no real posters).
- **Audit.** Every change is logged with who, what and when.
- **Not wired yet: Studio edits do not reach the viewer catalogue.** Home, browse and title pages keep reading the original seed data until the catalogue API (Increment 5) serves published titles. The Collections page says so.
- **Not in this increment:**
  - trailer uploads (they use the same upload flow in Increment 6);
  - people as their own records (credits are names and roles for now);
  - real system health (the API's checks of database, Redis, storage and queues, Increment 4+). In the meantime the health page runs browser-side checks: the API, the jobs, media delivery and the service worker.
- Analytics figures are seeded for the preview and labelled as such.

## D-048 Landing, splash and marketing pages

- **`/` is the marketing home for signed-out visitors.** The temporary redirect to `/home` is gone. A pre-paint script sends signed-in visitors (from the session hint) straight to `/home`, so there is no flash.
- **The landing page** has:
  - the cinema hall (CSS everywhere; WebGL on capable devices, from the Increment 2 kit);
  - the headline, tagline and an email capture: a plain GET form to `/signup?email=`, so it works before JavaScript;
  - Continue with Google, and Browse without an account;
  - the Frame by Frame journey;
  - four tilting feature cards (pointer tilt only with a fine pointer and without reduced motion);
  - a final call to action;
  - a footer with Help, Privacy, Terms and For creators.
- **Splash** (spec 8.1). The orb over a dark horizon with its reflection in the water, the wordmark animating in, the tagline and a loading bar. It is pure CSS, shown before paint once per browser session, gone after about 1.8 s, and never shown with reduced motion.
- **Language picker** (English, Yorùbá, Hausa, Igbo). Every translation is in the HTML, and `html[data-lang]`, set before paint from localStorage, shows one, so nothing flashes and no JavaScript is needed. Only the landing hero is translated. **The Yorùbá, Hausa and Igbo strings are drafts that need a native speaker's review before launch.** The rest of the interface stays English until full localisation is planned.
- **Scroll journeys** (`/`, `/experience`, `/together`, `/technology`, spec 9):
  - scroll position maps to 0–8 s and reverses on the way up;
  - frames draw on a canvas and load sparse-first (every 16th, then 8th, …), four requests at a time, only once the journey is near;
  - frame 1 is a real `<img>` (eager with high priority on the journey pages), so it can be the LCP;
  - Data Saver, slow networks and reduced motion get 12 small stills that cross-fade with scroll (about 80 KB per page);
  - real HTML copy, and "Skip to sign up" on the journey pages.
- **Placeholder frames.** Until the four videos are made from `docs/MARKETING_VIDEO_PROMPTS.md`, the frames are original art drawn from code (`lib/journeys/frames.ts`). `scripts/export-journeys.mjs` renders them at build time to `public/journeys` (git-ignored; 96 frames at 960×540 plus 12 stills per journey, 0.7–2.7 MB per journey). Swapping in the real footage means replacing those files: the player stays the same.
- **Privacy and Terms are plain-language drafts**, marked as such on the page. The binding texts need counsel before launch.

## D-049 Register the service worker after the first interaction window

- **The problem.** CI's "pointer tilt answers within 1 s of load" check (owner decision, D-037) failed on two of the last three commits: 1036 ms and 1058 ms. The service worker registered on `load`, the same moment the interactive hero's chunks start loading. Its install and its claim of the page competed with them for the main thread and the network.
- **The fix.** Registration now waits 3 s after `load`, then for an idle moment (at most 5 s more).
- **Measured** on the timing project, desktop tilt, 8 runs each, on this (slower than CI) VM: median 2185 ms before, 1797 ms and 1765 ms after (two runs).
- **Cost.** The offline shell and the downloads cache are set up a few seconds later on a first visit. Downloads still play offline, and the offline-shell tests pass.

## D-050 No first paint of a half-parsed page; timing checks without retries

- **The flake.** CI's "hero swaps … invisibly" check failed once with a small layout shift on Desktop Chrome and passed on retry. Its shift attribution, now recorded by the test, showed the real cause. Under the mobile CPU profile, Chrome's HTML parser pauses mid-document, and Chrome paints what it has so far. The rest arrives a frame later and pushes what is already on screen:
  - the hero copy (the third, longest title arrives late; the block grows from 354, 448 or 472 px to 516 px);
  - the header's right-hand controls (from one icon to all four);
  - the hero's poster column;
  - on phones, a bottom-bar icon (its label arrives a frame later).

  This is not specific to tests: slow phones do the same.

- **What was ruled out.** Font loading: blocking fonts seemed to stop it, but switching to `font-display: optional` changed nothing (8 of 25 loads still shifted), so fonts stay on `swap`.
- **The fix.**
  - `<link rel="expect" href="…" blocking="render">` holds the first paint until the named element is parsed: the end of the top bar on every app page (`#nav-end`, app layout), and the end of the hero on Home (`#hero-end`). Both are early in the document, so FCP and LCP should not move; CI's Lighthouse run checks this.
  - Browsers without `blocking="render"` ignore it and behave as before.
  - The bottom bar (after the page content) is not held. Instead each icon is pinned 10 px from the top instead of centred with its label, at the same position as before.
- **Measured.** A local trace of 25–40 loads per device at 4x CPU slowdown, counting layout shifts:
  - before: 9 of 25 (Desktop Chrome);
  - after: 0 of 40 (Desktop Chrome) and 0 of 40 (Pixel 7).
- **Guard.**
  - The timing project has no retries.
  - CI also runs the timing spec 10 times on first attempts only.
  - The test records which element shifted, so any future failure names its cause.

## D-051 Unsent library changes survive leaving the page

- **The bug** (found while testing the renamed "Continue watching for {profile name}" row). For a signed-in viewer:
  - every page load replaced the device's copy of the library (watchlist and progress) with the account's;
  - changes are sent about 400 ms after they happen;
  - so leaving a page inside that window lost the change. For example: stop watching and open Home at once, or add to My list and navigate. Going offline and reloading lost changes the same way.
- **The fix.**
  - What is not yet sent is also recorded on the device (`afterglow:library-pending`: owner profile, whether the watchlist changed, which titles' progress changed or was removed).
  - On the next page load, for the same profile, the device's copy wins for exactly those items, and they are sent then.
  - Everything else still comes from the account, so changes made on another device still arrive.
- **Not covered.** Progress is per title and carries a timestamp. The watchlist is sent as a whole list, so an unsent watchlist change on this device wins over a watchlist change made meanwhile on another device. This is acceptable for mock data; the real API (Increment 4) should take watchlist add/remove operations rather than whole lists.

## D-052 End-of-Increment-3 bundle pass

Goal (owner): bring the viewer routes toward ≤ 150 KB gzipped first-load JS, and stop and report at 150–160 KB rather than cut features. Every route shares about 146.7 KB (React DOM 71.9, Next.js 46.4, router and shell about 28), so a route has about 3 KB of its own before 150.

**Only code the first screen does not need was moved.** Each item below loads on demand or in idle time after `load`. Nothing was removed, and no main content was moved behind a request it did not already wait for.

| Change                                                                                                                                                                                                                                                                   | Before → after (gzipped)              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `/title`: Reviews and More like this (the only parts using TanStack Query, the title cards and Framer Motion) load as they near the viewport. Their placeholders are their own loading states, so nothing shifts. The rating form uses the shared query client directly. | 197.2 → 160.8 KB                      |
| Forms: Zod Mini instead of classic Zod (same library and checks, tree-shakable)                                                                                                                                                                                          | sign-in routes −13 KB                 |
| Forms: validation (Zod plus the resolver) loads on first validation and is prefetched in idle time after `load`; behaviour is unchanged                                                                                                                                  | `/login` and `/signup` 192 → 161.7 KB |
| `/profiles`: the add/edit form (React Hook Form) loads when it opens                                                                                                                                                                                                     | 193.8 → 150.0 KB                      |
| `/parties`: the Hosting tab's 3D ticket and controls load with that tab's list; Start a party loads when opened                                                                                                                                                          | 176.1 → 161.1 KB                      |
| `/watch`: the captions/audio and quality menus load in idle time or on first open                                                                                                                                                                                        | 165.2 → 164.4 KB                      |
| `/offline`: the quality picker loads when it opens                                                                                                                                                                                                                       | 163.0 → 161.7 KB                      |

**Not changed: `/movies`, `/search`, `/mylist`, about 191 KB.** Their main content is the card grid. What it needs beyond the shared base:

- Framer Motion, about 16 KB: card tilt (spec 5.1) and the card-to-modal shared-element morph (spec 5.3, `layoutId`).
- TanStack Query, about 10 KB: the spec's data layer, which also drives infinite scroll.
- The cards and view, about 19 KB.

Even with Framer and TanStack both out of the first load these routes would be about 166 KB. That would take changing how spec-named pieces work: static-first cards with Framer loaded later, and a manual card-to-modal transition in place of `layoutId`, or a lighter data layer on these routes. This is left to the owner.

The shared shell is almost all Next.js internals; the app's part of it is about 2 KB.

## D-053 The interactive hero's download starts at `load`, not after hydration

CI's new 10-attempt timing step (D-050) showed the Desktop pointer-tilt check passing only 6 of 10 first attempts, failing at 1000–1313 ms against its 1 s budget. The layout-shift checks passed 20 of 20.

Cause: the download of the interactive hero (and Framer's features) was started from the component's effect. Under a slow CPU, hydration and effects run hundreds of milliseconds after `load`. In a local trace at 4× CPU slowdown the chunks were requested 600–930 ms after `load`.

Fix: the request now starts from `HomeHero`'s module code as soon as `load` fires, and is shared with the component. With this change the same trace shows 350–650 ms. Nothing loads before `load`, as D-035 requires, and the static first-paint hero is unchanged.

## D-054 Card motion loads on demand; the detail modal's artwork flies from the card

Owner decision: load the card tilt only on hover and fine-pointer devices, and the modal animation in idle time, so touch devices don't download Framer Motion up front.

- **The card:** `Poster3D` renders without Framer Motion, with the same markup and test ids as before.
- **The tilt driver:** `components/3d/poster-tilt.ts` drives the card's elements with Framer's springs outside React (`springValue`, `frame`): rotateX ±8°, rotateY ±12°, the lift, glare, rim light and shadow.
  - On fine pointers it is fetched right after `load`, and the pointer position it missed is applied when it attaches.
  - Elsewhere it is fetched only for keyboard focus (`:focus-visible`; the focus a tap leaves does not count) or the opt-in phone tilt. Data Saver and reduced motion never fetch it.
- **The morph (spec 5.3):** the modal measures the card's box on screen (`data-morph-id`) and flies its artwork from there with Framer's `animate`, then back on close. The card is transparent while the artwork is in flight; it is not hidden, so focus can return to it. The modal loads with the title route, as before.
- **Wrappers removed:** browse, search, My list, More like this and the Home rows no longer wrap themselves in `MotionRoot`. Only the Top 10 coverflow, the interactive hero, the hosting ticket and the modal still use Framer.
- **Bug fixed:** the browse grid built its card ids from the pathname. Opening the modal changes the URL, so every id changed and the artwork had no card to fly from (this also affected the `layoutId` morph). The id is now stable.

Measured (gzipped first load): `/movies` and `/search` 192.2 → 172.6 KB, `/mylist` 190.8 → 171.3 KB. The e2e checks on a phone find neither Framer nor the tilt driver loaded after `load` and 3 s idle; with a mouse, only the 5.9 KB driver.

## D-055 Browse pages render their first page of results on the server

Lighthouse CI on `/movies` (D-056) measured LCP 3462 ms, TBT 254 ms and CLS 0.079 (the bottom nav moving when the grid arrived). The pages were prerendered with only a skeleton: the filters come from the URL, which a prerender cannot know, so the grid always waited for the JavaScript and the mock API.

- `/movies`, `/series`, `/anime` and `/discover` now render per request.
- They read the filters from `searchParams`, fetch the facets and the first page together, and pass the page to `BrowseView` as its query's initial data. A filter change starts a fresh query.
- The URL-to-query code moved to `lib/browse.ts` so the server can use it.
- Trade-off: no static prerender. Each request runs the API call, which the real backend will cache (Redis, §6). This is reversible if Next.js partial prerendering is adopted.

## D-056 Lighthouse CI on /title, /movies and /watch; per-route bundle caps from measurements

Owner decision (Option 1 after D-052): measure the routes, then cap them.

- **Lighthouse CI:** it now runs 5 measured runs on each of `/home`, `/title/okada-kings`, `/movies` and `/watch/okada-kings`, all warmed first, with the same assertions on every route.
- **Caps:** each is the measured size rounded up to the next whole KB, plus 1 KB: `/title` 162 KB (measured 160.9), `/movies` 174 KB (172.6), `/watch` 166 KB (164.4). `/home` stays at 160 KB.
- **Other routes:** they keep the interim 200 KB cap. `/search` and `/mylist` share the `/movies` code (172.5, 171.3 KB) but are not measured by Lighthouse, so they get no cap yet.
- **Also fixed by the first measurement:** `/title` scored 0.98 for accessibility because its sections were `h3` directly under the page's `h1`. Section headings now follow where the body renders: `h2` on the full page, `h3` in the modal (whose title is `h2`).

## D-057 TanStack Query loads on demand in browse and search; My list does without it

Owner decision: the last bundle step. Now that the browse grids are server-rendered, browse, search and My list load TanStack Query only when they need it, not on first load. Caps are set at the measured size plus 1 KB.

- **Browse** (`/movies`, `/series`, `/anime`, `/discover`): `BrowseView` renders the server's first page and facets with plain React. `components/data/live-query.tsx` holds TanStack Query and is imported on demand. It mounts for the next page (infinite scroll or Load more), a retry, or a query the server has not rendered. A filter or sort change is a navigation, and since D-055 the server renders the new filter's first page, so it needs no TanStack Query either. The grid dims at once, with `aria-busy`, while that page comes. It renders nothing; it runs the query and reports its state to the view, so the markup does not change when it arrives. If the module itself fails to load (offline), the grid shows its error with Retry, which fetches it again.
- **Search:** `/search` now renders per request. The server fetches the popular list and, for a shared `?q=` link, the results. The live module loads when the query changes, or when the server could not get a list. While a new query loads, the last results stay up, as before.
- **My list:** the ids live on this device and sorting is local, so the only fetch is one per change of ids, plus Retry. It uses plain `fetch` and no TanStack Query at all.
- **Query keys** moved to `lib/api/keys.ts`, so the views can name cache entries without importing the client.
- **Still on TanStack Query up front:** the title modal and page (`QueryProvider`), unchanged.

Measured (gzipped first load, local build): `/movies` 172.6 → 161.9 KB, `/search` 172.5 → 162.3 KB, `/mylist` 171.2 → 160.5 KB. Caps (measured + 1 KB, rounded up to the whole KB): `/movies` 163, `/search` 164, `/mylist` 162. `/series`, `/anime` and `/discover` use the same code as `/movies`.

Trade-off: `/search` loses its static prerender, as browse did in D-055; the real search API will be cached the same way.

## D-058 Phone layout: browse pages were wider than the screen

Owner bug report (2026-12-24, Android, Vercel preview): from `/discover`, tapping a card opened a title view cut off on the right, with no side padding and an empty art box.

- **Cause:** the title view was not at fault, and neither was the flight animation. Reproduced with Playwright on Pixel 7 and a 360 px viewport: `/movies`, `/series`, `/anime` and `/discover` were 1063–1215 px wide before any tap.
  - Each filter select has a visually hidden label (`sr-only`, `position: absolute`). Nothing in the scrolling filter row was positioned, so those labels were placed against the page, outside the row's scroll clipping, and widened the document. Mobile Chrome then laid the page out at that width. The fixed-position modal took the wide layout, and the phone showed only its left part.
  - A smaller 6 px overflow came from the poster cards' 3D layers in the grid's right-hand column.
- **Fix:** the filter row is `relative`, so it contains its labels. The app's `<main>` is `overflow-x: clip`, which contains the card layers without clipping their lift and, unlike `hidden`, keeps `position: sticky` working.
- **Guard:** `e2e/mobile-layout.spec.ts`. On Pixel 7 and at 360 px, from Home, Movies, Series, Anime, Discover, Search and My list, the modal and the full title page must have:
  - no horizontal overflow;
  - at least 12 px side padding for the heading and the actions;
  - the artwork loaded, full-width, on screen and opaque.

  Every route is also checked at 360 px, signed out and signed in, including Studio in its admin preview, a party room and a title editor. With the fix undone, the spec fails on exactly the four browse routes and the Discover entry point.

- **Also fixed:** the e2e suite caught an intermittent bug (1 in 10 runs). Search writes the typed query into the URL after a 150 ms pause. If a result was opened within that pause, the write landed on the title's URL (`/title/okada-kings?q=okada`), because the search page stays mounted under the modal. It now writes only while `/search` is the current page.

## D-059 Phone layout pass: switches, bars, marketing header

Owner bug report (2026-12-24, Android, Settings), handled together with D-058 as one mobile layout pass. Every route was audited at 360 px and 412 px (Pixel 7): top, middle and bottom screenshots, signed out, signed in and as Studio staff, plus the title modal and a party room (100 page states).

Fixed:

1. **Switch knob outside its track** (Settings; the app's only custom switch).
   - Cause: the knob had no `left`, so it started from the button's centred text position and the translate pushed it past the track. On: off the track's right end, cut at the screen edge. Off: the knob sat on the right, so an off switch looked on.
   - Fix: the knob is placed from the track's left edge, the track has a fixed size and doesn't shrink, and the knob travels 4 px from each end.
2. **See-through header and bottom nav**.
   - Cause: the bars used `.glass`, 72% black plus a blur. `globals.css` declared both `-webkit-backdrop-filter` and `backdrop-filter`, and the CSS pipeline kept only the prefixed one, which Chrome ignores. So on Android there was no blur and content showed through.
   - Fix: write only the standard property (the pipeline now emits both). The fixed bars use a new `.bar` style, 94% black plus blur, and fully solid where the browser has no backdrop filter. The top header turns into the bar as soon as the page scrolls at all (threshold 0, was 8 px).
3. **Marketing header** (/, /experience, /together, /technology, /help, /privacy, /terms, /creators).
   - At 360 px, "Get started" was cut off at the right edge (wordmark + language picker + button ≈ 450 px).
   - The header also stayed a transparent fade over scrolling copy.
   - Fix: it becomes the solid bar once scrolled. Under 640 px the language picker moves from the header to the top of the footer.
4. **Content under the bottom nav**: already fully clear at the end of every page (`<main>` has had bottom padding for the nav height plus the safe area since Increment 1). What the owner saw mid-page was the see-through nav (item 2).

Guard: `e2e/mobile-layout.spec.ts` with `e2e/layout-checks.ts`, on Pixel 7 and 360 px. Every route signed out, signed in and as Studio staff, plus the modal and a party room, checked at the top, middle and end of the page:

- no horizontal overflow;
- no control, or part of one, outside the screen or its own box, and switch knobs inside their tracks;
- the last content fully above the bottom nav (or the screen edge) after scrolling to the end, once lazy content stops loading;
- header and bottom nav at least 90% opaque while content scrolls under them.

The switch test flips every switch and checks both states. With the fixes undone, the spec fails on all four reported problems on both phones.

## D-060 Main-thread work on /title and /watch; tilt timing measured on its own

Owner decision (2026-12-24): keep the 200 ms TBT budget; aim for ≤ 150 ms on CI across 3 consecutive green runs; no bundle cap goes up; one focused pass, then report the measured numbers and the remaining long tasks.

Profiled with a 4x CPU slowdown on a Moto G4 profile (long-animation-frame script attribution, source-mapped CPU profile) and with Lighthouse's own long-task list. Top long tasks before the pass:

| Page | Task | Source |
| --- | --- | --- |
| /title | ~200–240 ms | hls.js: the trailer preview attached at load, even below the fold |
| /title | ~210 ms | the mock transport (msw, tough-cookie, tldts), loaded for the Circle and rating sections mounting at once |
| /title | ~100–120 ms | React hydration of the whole title view |
| /watch | ~220 ms | React hydration |
| /watch | ~180–210 ms | hls.js (needed to start playback) |
| /watch | ~150–180 ms | the mock transport and seed data (playback authorization is the first request) |

Changes:

1. **Trailer without hls.js where the browser plays HLS itself.** A muted preview needs no quality menu or audio tracks, so on Safari, Chrome on Android and recent desktop Chrome the trailer uses the browser's own HLS. hls.js loads only where it cannot. The trailer also attaches only once it is actually on screen (no margin), and after load and an idle moment. The full player keeps hls.js for data modes and audio tracks.
2. **Server-rendered title view.** On a direct load the title page is now mostly plain HTML: the badges, synopsis, reaction heat bar, cast and crew and availability render on the server. Only the backdrop, the actions, the episode list, the trailer and the sections below the fold hydrate (`TitleIslands.tsx`). The modal renders the same tree on the client. Headings take their level as a prop on the server parts.
3. **Movie Circle and rating sections load as they near the screen**, like reviews and More like this. So the mock transport is no longer fetched and run during the load of /title.
4. **Deferred sections above one that loads load with it.** A jump to the end (End key, an in-page link, a restored scroll, or a scroll inside the modal) passes sections without making them intersect. They would have stayed placeholders above the reader. The e2e suite caught this, and `tests/deferred-section.test.tsx` covers it.

Not changed on /watch in this pass: hls.js (581 KB raw, 181 KB gzipped, the full build) is needed to start playback, and the light build lacks the alternate audio tracks the player uses. The mock transport is a mock-mode cost that the real API replaces with one request. See the report for the remaining long tasks.

**Hero-tilt timing test.** The old check started its clock at `load` and polled from the test runner, so it timed page load, the hero swap, the test's own round trips and the tilt together. It failed about 1 run in 20 at 1025 ms. Now:

- the swap (load → interactive hero) is timed and asserted on its own, as the swap test already did;
- the tilt response is timed in the page, from the first pointer move over the interactive poster (the event's timestamp) to the first frame whose poster plane is transformed, starting after the swap's frame;
- one untimed warm-up run, then the median of 5 cold-context runs, each with a 4x CPU slowdown.

The 1000 ms limit is unchanged.

## D-061 Temporary /watch TBT cap; a less noisy Lighthouse gate

Owner decision (2026-12-24), after D-060's measurements.

**Temporary cap on /watch.** The CI Lighthouse TBT cap for `/watch/*` is **300 ms**, and it is temporary. Every other route keeps 200 ms, and no other budget changes (LCP 2.5 s, CLS 0.1, performance ≥ 0.9, accessibility ≥ 0.95, best practices ≥ 0.9, every bundle cap). It sits in `lighthouserc.json` as a separate `assertMatrix` entry that matches only `/watch/`.

The remaining /watch long tasks are React hydration, hls.js (the full build, kept for alternate audio) and the in-browser mock transport behind the playback request. The real API replaces that last one in Phase B. The cap comes off under the Phase B exit criterion in `docs/STATUS.md`.

**Lighthouse gate** (`scripts/lighthouse-gate.mjs`, `pnpm lighthouse:gate`):

- 7 runs per URL, judged on the median, after the workflow's discarded warm-up run (D-036).
- Each route is asserted on its own against its budgets.
- A route that fails is measured once more, after its own discarded warm-up run. The job fails only if that second measurement fails too. The budgets are the same on both attempts.
- Every attempt's medians and every run's values (TBT among them) go to the job summary, with PASS or FAIL per route and attempt.
- Reports are kept in `frontend/lighthouse-runs/<attempt>/<route>/` and uploaded with the CI artifact.

## D-062 Storage and CDN: Cloudflare R2

Owner decision (2026-12-24, start of Phase B).

- Production object storage is **Cloudflare R2**. Local development uses **MinIO**.
- Both sit behind `integrations/storage`, through one S3-compatible client, so the code is the same either way.
- Buckets are private.
- Video reaches players only through **short-lived signed CDN URLs**. FastAPI authorizes playback and signs the URL. It never proxies or streams media (spec rule 7).
- Uploads go from the browser straight to storage with presigned multipart URLs (Increment 6).

## D-063 Email: Brevo, through a priority queue with a daily cap

Owner decision (2026-12-24).

**Provider.** Brevo, on the free plan (300 emails a day), called through its HTTP API behind `integrations/email`, so it can be swapped later. Development sends to Mailpit over SMTP instead.

**Priority.** Every email goes through Celery, in three queues, and the worker drains them in this order:
1. `email_security`: verification codes and password resets.
2. `email_party`: watch-party invites and reminders.
3. `email_bulk`: digests and marketing.

**Daily cap.** Redis counts the day's sends, per UTC day (Brevo's quota day is configurable).
- Near the cap, bulk email is held until the next day, with a warning logged.
- Party email is held once only the security reserve is left.
- Security email is never held or dropped. If the provider refuses it, it is retried.

**Domain and bounces** (from Increment 12, the email system):
- SPF, DKIM and DMARC are set up for the sending domain.
- Bounce and complaint webhooks are handled.
- Bounced or complaining addresses go on a suppression list and are not sent to again.

## D-064 Launch catalogue: open licences and recorded permission only

> Replaced by D-088 (2026-12-28): direct licences from producers and rights owners only. Kept for the record.

Owner decision (2026-12-24).

**What can launch.** The launch catalogue holds only:
- public-domain titles;
- Creative Commons titles;
- titles uploaded by their creator or owner, with recorded permission.

There is no licensed studio content.

**Recorded per title** (from Increment 5):
- the licence type (public domain, a named CC licence, or creator/owner permission);
- the source (where the work and its licence come from);
- proof (a URL or a stored document).

**Enforcement.** The server refuses to publish a title without all three. The Studio shows what is missing.

## D-065 Accounts on the real API: sessions, CSRF, staff MFA and per-area switching

Increment 4 (2026-12-24). Reversible defaults, chosen under spec rule 14.

**Sessions.**
- Signing in issues a random 256-bit token in an httpOnly cookie (`ag_session`, `SameSite=Lax`, `Secure` when deployed). Lifetimes and rotation: D-066.
- The database stores only the token's SHA-256 digest, so a database leak gives no usable sessions.
- One session per device: signing in again on a device replaces its old session.
- A password reset signs out every device. A password change signs out every other device.

**CSRF.**
- Every response under a session carries `x-csrf-token`: an HMAC (with `SECRET_KEY`) of the session id.
- The web app keeps it in memory and sends it back on every POST, PUT, PATCH and DELETE.
- Other sites cannot read it, because CORS only exposes it to the web app's origin.
- Sign-up, sign-in and email-link requests do not need it, since they act without an existing session.

**Same-site deployment.**
- In production the web app is served on `<domain>` and the API on `api.<domain>`.
- The session cookie is then first-party and `SameSite=Lax` holds.
- A web app on a different site from the API would need `SameSite=None`. That choice is deliberately not the default.

**Passwords and lockout.**
- Passwords are hashed with Argon2id (argon2-cffi defaults), rehashed on sign-in when the parameters change.
- Unknown emails cost a full hash too, so timing and answers reveal nothing.
- ~~Five failed sign-ins per email lock that email for 15 minutes.~~ Replaced by progressive delays and a human check (D-066). Per-IP limits cover sign-in, sign-up, password reset and Google.
- Limits are fixed windows in Redis, keyed by a digest of the subject.

**Google sign-in.**
- Authorization code flow with PKCE, a state cookie bound to the browser, and a nonce.
- The ID token is taken straight from Google's token endpoint over TLS (OpenID Connect Core 3.1.3.7). Its issuer, audience, expiry, nonce and `email_verified` are checked.
- A Google account links to an existing account with the same verified email.
- The `next` path is checked, so the flow can never be used as an open redirect.

**Staff MFA (spec 13).**
- Admin, editor and moderator requests need a TOTP check on the session within `MFA_MAX_AGE_HOURS` (12).
- TOTP secrets are AES-GCM encrypted with `DATA_ENCRYPTION_KEY`. Codes are single-use (replay of the same or an older step fails) and rate-limited.
- Staff cannot turn MFA off. Creators need no MFA.
- The first admin is granted in the database (RUNBOOK). After that, admins grant roles in Studio. Every grant is audit-logged, and the last admin cannot be removed.

**Mock contract.**
- Endpoints, shapes, status codes and messages match the web app's mock (D-028), so the UI needs no change.
- Additions are supersets: `/studio/me` adds `mfa_enabled` and `mfa_fresh`; `/studio/users` adds `next_cursor`.
- A wrong current password stays 400 VALIDATION_ERROR, as in the mock.

**Per-area switching (Phase B).**
- `NEXT_PUBLIC_API_LIVE_AREAS=auth` sends account requests to the live API while every other area stays on the mock. The account requests are sign-in, profiles, library, settings, export, deletion and Studio roles.
- In that mixed mode the mock takes its identity (and Studio roles) from the live session, so its rules apply to the real account.
- Without the flag the build is unchanged and all-mock.
- The mock stays available per area until that area is done and tested. The CI job `e2e-live` runs the account flow against the real API with Postgres and Redis.

**Deferred (listed, not in the code):**
- the `guest_sessions` table (Increment 8, with guest playback);
- bounce and complaint webhooks, the suppression list and the new-device email (Increment 12);
- a title foreign key on watchlist and progress rows (Increment 5, when titles live in Postgres).

## D-066 Account hardening after the Increment 4 review

Owner request (2026-12-24). Where the request left a detail open, the default chosen is marked *default*.

**No lockout; slow down and challenge instead.**
- Each failed sign-in adds to two sliding one-hour counts in Redis: one per email address, one per IP.
- Per address: 3 free tries, then a wait of 1, 2, 4… seconds before the next try, at most 30 s. Per IP: 10 free, then the same doubling, at most 60 s. The API answers 429 with `Retry-After` while a wait runs.
- From 3 failures for an address, or 10 from one IP (*default*), the next sign-in needs a Cloudflare Turnstile answer (403 `CHALLENGE_REQUIRED`). The owner said "after 3 failures"; per IP the threshold matches the IP's free tries, because many people in Nigeria share one carrier-grade NAT address and a few typos there must not challenge everyone.
- The right password always works once the wait has passed and the check is answered, so an attacker cannot lock an owner out. A success clears the address's count, never the IP's; a password reset clears the address's count.
- Turnstile is verified server-side (siteverify, with the client IP) and fails closed: if Cloudflare cannot be reached, the check fails. Staging and production refuse to start without `TURNSTILE_SECRET_KEY`. In development, without a key, any non-empty answer passes and the web app shows a labelled preview checkbox.
- The widget's script loads only when a check is needed, so no page pays for it up front.

**Sign-up reveals nothing.**
- `POST /auth/signup` always answers 202 `{status: "check_email", email}` after the same work (a full Argon2 hash), whether or not the address has an account.
- A new address gets a pending sign-up (`signup_requests`: the hashed password and name, a hashed single-use token, 24 h) and a link. The account is created only when the link is opened, already verified, with one profile, and that browser is signed in. Nobody can create an account for an address they cannot read, which also stops account pre-hijacking.
- A taken address gets an email to its owner ("someone tried to sign up with this address; sign in or reset your password").
- At most 3 sign-up emails per address per hour; beyond that the answer is the same and nothing is sent.

**TOTP backup codes.**
- Turning two-step sign-in on returns ten codes once (`XXXX-XXXX`, from an alphabet without 0/O/1/I/L). Only an HMAC-SHA256 of each (keyed with `SECRET_KEY`) is stored, in `mfa_backup_codes`.
- Each code signs in once in place of an authenticator code (`POST /auth/mfa/verify`). Use is audit-logged.
- `POST /auth/mfa/backup-codes` replaces all ten, and needs a fresh authenticator code: a backup code cannot mint more backup codes. Studio shows how many are left.
- Studio's two-step screen offers "Use a backup code", and the codes screen needs "I've saved these codes" before Studio opens.

**Account deletion with a grace period.**
- `DELETE /me` (email and password confirmed) sets `users.delete_after` to now + 7 days, signs out every device, and emails a link that keeps the account (`POST /auth/restore`, single use, valid for the 7 days).
- Until then the account cannot be used: password sign-in answers 409 `ACCOUNT_DELETION_PENDING`, Google sign-in returns to `/login?error=deletion_pending`, and no session is honoured.
- An hourly Celery beat task (`accounts.purge`) erases due accounts and everything they own, audit-logged as `account.deleted`. It also removes ended sessions, expired links and expired pending sign-ups. Once erased, the address can sign up again.

**Session limits.**
- Absolute expiry: 30 days after sign-in, never extended. Idle expiry: 14 days without use (`last_seen_at`, written at most hourly).
- A new session token (and CSRF token) on sign-in, password change, turning on or passing two-step sign-in, and role changes. The old token stops working at once. Rotation keeps the original absolute expiry.
- A role change signs the user out everywhere (*default*). When admins change their own roles, their other devices are signed out and this one gets a new token.
- Migration 0003 caps existing sessions at 30 days from creation.

**Operator command.** The first admin comes from `python -m app.cli grant-role <email> <role>` (audit-logged), replacing the raw SQL in the RUNBOOK.

**Bundle headroom.**
- /home was 159.6 KB of its 160 KB cap; it is now 156.3 KB, with the cap unchanged.
- The artwork kit is split. `lib/art/urls.ts` holds sizes and file URLs, `lib/art/meta.ts` adds palettes and `describeArt`, and the SVG renderer stays out of every client bundle.
- The hero's title treatment is worked out on the server. An image fallback loads the palette table only when an image actually fails, and shows a neutral gradient until it arrives.


## D-067 Catalogue on the real API: availability, territory, age by territory, cache, search

Owner request (2026-12-25), with the Increment 5 plan. Where the request left a detail open, the default chosen is marked *default*.

**One availability rule, applied on the server everywhere.** Browse, search, Home, title pages, similar titles and people's titles all use the same SQL condition (`app/modules/catalogue/availability.py`). Playback authorisation uses it from Increment 8. A title is shown only when all of these hold:
- It is published, or scheduled and its publish time has passed.
- It has a licence record: type, source, proof and owner (D-064; the types are D-088's).
- Now is within the licence window, `starts_at` ≤ now < `ends_at`.
- The territory passes: an allow list contains it, or a deny list does not.
- Within the viewer's age limit: the title's rating *in the viewer's territory* (`title_age_ratings`), or its own rating where that territory has none, is at most the profile's `max_age`. Kids profiles have 10 (Increment 4); guests and adult profiles have no limit.

An expired or out-of-territory title disappears by itself: there is no job to run, because every read checks the clock. A title page answers 404 `TITLE_NOT_FOUND` for unpublished, unlicensed or out-of-window titles (nothing is revealed), 403 `TITLE_NOT_AVAILABLE_IN_REGION` outside its territories, and 403 `TITLE_AGE_RESTRICTED` above the profile's limit. The web app shows "Not available in your region" or "Not available on this profile" for the two 403s.

**Licence fields.** `licence_type` (public domain, CC0, the six CC BY variants, or the owner's recorded permission), source, proof URL, owner, `starts_at`/`ends_at` (UTC), allow or deny territories, the free tier, and the flags (downloads, clips, live commentary, guest playback, translation). `drm_required` drives the native player choice of D-019 (`NATIVE_LIBVLC.md`). A DRM title is never offered as a PWA download: `downloads_allowed` is false whatever the downloads flag says.

**Publishing gate.** `POST /studio/titles/{id}/status` refuses to publish or schedule with 422 `RIGHTS_INVALID`, listing what is missing: licence type, source, proof, owner, a licence that has not ended, or at least one territory for an allow list. Then it checks `VIDEO_NOT_READY`: there must be a processed H.264 ladder (`video_ready_at`, set by the pipeline in Increments 6–7). Studio shows the same list ("Before this title can publish, add: …").

**Studio: licences ending soon.** `GET /studio/licences/expiring?days=30` lists them, soonest first, and the Studio overview shows it.

**Scheduled titles.** These are visible from their publish time by the rule above. A Celery beat task (`catalogue.tick`, every minute) then marks them published and clears the cache.

**Territory.**
- The API trusts a country header only when `COUNTRY_HEADER` names it, e.g. `cf-ipcountry` behind Cloudflare. The API must then be reachable only through that CDN.
- `XX` and `T1` (unknown, Tor) and anything that is not two letters fall back to `DEFAULT_TERRITORY` (NG, the launch market).
- Server renders call the API from the web server's own address and region. With a shared `RENDER_KEY` (32+ characters, server-only on both sides), the web server may name the viewer's IP and country (`X-Afterglow-Viewer-IP`, `-Country`). Without the key those headers are ignored. This also keeps per-IP limits such as search's (60 a minute) counting viewers, not the web server.
- The web app's server reads the visitor's country from `VIEWER_COUNTRY_HEADER` (*default* `x-vercel-ip-country`).

**Cache (Redis).**
- Each answer is cached under `cat:{generation}:{endpoint}:{territory}:{age limit}:{hash of the query}`.
- Every Studio change, every licence and status change, and the scheduled-publish task bump the generation (`INCR cat:gen`), so every older answer is unreachable at once.
- TTL: `CATALOGUE_CACHE_TTL` (60 s), jittered ±20 %, and never past the next licence start or end, scheduled publish, or collection start or end. An answer cached a second before a licence ends expires with it.
- Stampedes: on a miss, one request computes under a 5-second `SET NX` lock. The others poll for up to 1 s, then compute without caching.
- With Redis down, reads come straight from Postgres.
- Answers carry `Cache-Control: private, no-store`: they depend on the viewer, so no shared cache may keep them.
- `afterglow_catalogue_cache_total{endpoint,result}` counts hits, misses, waits, timeouts and Redis errors.

**Search.**
- Text is folded with `unaccent` through an immutable wrapper, `f_unaccent`, so it can be indexed: "Ọmọ Ìyá Mi" matches "omo iya mi", "Ụlọ Nne m" matches "ulo nne", "Ɗan Ƙauye" matches "dan kauye", and "Kōri" matches "kori".
- Matching combines a full-text index over the folded title (`simple` configuration: the catalogue is multilingual) with `pg_trgm` trigram and word-similarity indexes on folded titles and people's names.
- Ranking scores: exact 1, prefix 0.95, word prefix 0.9, substring 0.8, full-text 0.85, otherwise trigram similarity up to 0.79, with a 0.3 floor. Results without a strong (0.8+) hit are flagged "including close matches".
- Genres and moods match by folded name. A strong person match adds their titles.
- Popular searches count the title, person or genre each search found (a Redis sorted set per territory per day, last 7 days), never the raw query text, so no personal text is kept.

**Library.** Watchlist and progress rows now reference `titles` (foreign key, cascade). A device holding an id the catalogue no longer has drops it quietly. Progress for an unknown title is 404.

**Placeholder catalogue.** `python -m app.cli seed-catalogue` loads the same 43 original titles, ids and slugs as the mock, exported by `frontend/scripts/export-catalogue-seed.mjs`. Their licence records name the repository file as proof (D-064; since D-088 they are non-exclusive direct licences, as the placeholders are Afterglow's own work). The command refuses to run in production. Reference data (genres, moods, countries, languages) is in migration 0004, for every environment.

**Web app.** `NEXT_PUBLIC_API_LIVE_AREAS=auth,catalogue` sends these to the real API: home, facets, titles, title pages, similar, search, popular, people's titles, and the Studio catalogue (titles, rights, status, collections, expiring licences). Reviews, ratings and Studio uploads, jobs and subtitles stay on the mock until their increments. With the catalogue live, Home, Browse, Search and title pages render per request, because their answers depend on the viewer. The mock build keeps them static.

## D-068 Browse loads its next page only once the viewer scrolls

Owner request (2026-12-25): /movies TBT to ≤ 150 ms median on CI, with long tasks reported before and after.

**What the profile showed.** /movies server-renders 18 cards, about 2.7 phone screens. The infinite-scroll sentinel looks 600 px ahead, so it fired during load and fetched page 2 straight away. That loaded TanStack Query and, in the mock build, the whole mock API (one 150 ms long task), then rendered 10 more cards. This was all inside the window Lighthouse measures, and on a phone it spent data on a page nobody had asked for yet.

**Change.** Until the viewer scrolls, wheels, touches or presses a key, the next page loads only if the sentinel is actually on screen (a very tall monitor), and only after load and idle. After the first interaction, the 600 px look-ahead applies as before. Discover, Series and Anime share the view.

**Measured (7 runs, Lighthouse mobile, local):** TBT median 256 → 95 ms; long tasks 5–8 per run (590–790 ms total) → 3–4 (329–461 ms); LCP unchanged (1058 ms).

## D-069 Increment 5 follow-ups: large screens, live render cache, RENDER_KEY, test accounts

Owner request (2026-12-25), after approving Increment 5. Where the request left a detail open, the default chosen is marked *default*.

**Browse on large screens.** Before any input, the next page loads only when the first one leaves the screen unfilled: the sentinel is on screen *and* the document has nothing to scroll. It then loads after load and idle, without input, and again after each page until the screen is full or the list ends. This replaces D-068's "sentinel on screen after idle" rule, which also fired on pages with a little to scroll.
- Measured: the six-column grid grows its cards with the width, so landscape monitors are filled by the first 18 cards. At 1920×1080 the sentinel is at 1599 px (page 1723 px); at 2560×1440 it is at 2079 px (page 2203 px); at 3840×2160 it is at 3039 px. These wait for a scroll. Portrait screens (1080×1920 up to 2160×3840) are not filled and load the next page by themselves.
- E2E (`browse-large-screens.spec.ts`): 1920×1080 and 2560×1440 wait for input and load on scroll; 1080×1920 and 2160×3840 fill without input.
- More columns on wide screens would change the design and is not part of this change.

**Live server-render cache.** With the catalogue live, Home, Browse and title pages render per request. Their catalogue answers depend only on the viewer's territory and age ceiling (D-067), so server renders share them.
- Each render asks `GET /catalogue/scope` once. The answer gives the territory, the age ceiling, whether the viewer is signed in, and the catalogue `version`: the generation (`cat:gen`, bumped by every Studio, licence and status change) plus the next licence boundary.
- The answers are cached with Next.js `unstable_cache` under that scope and version (`revalidate` 60 s as a safety net). Self-hosted, that is the server's own cache; on Vercel, the shared Data Cache. Any change moves every page to new entries at once, and so does a licence starting or ending.
- `experimental.useCache` is deprecated in Next.js 16.5, and `cacheComponents` would change how every page renders, so the cache is `unstable_cache` (*default*).
- The cached request carries no cookie and no viewer IP. It names the scope itself, with RENDER_KEY: the country, and the age ceiling (`X-Afterglow-Viewer-Max-Age`, a number or `none`), which the API honours only with a valid key. Nothing personal is cached.
- Covered: home, facets, titles, title, similar, people's titles. Search is not cached, because it is per query and rate-limited per viewer.
- Without RENDER_KEY, or when the API's Redis is down (`version: null`), pages render uncached, as before.
- Within one request, the page and its metadata share one read.
- E2E (`live-catalogue.spec.ts`): the second render of a title for the same scope does not reach the API; another territory does. The Studio rights test shows that a licence change takes effect at once.
- The API's licence-boundary marker is now looked up again once its time has passed, instead of being kept up to 5 minutes after it.

**Live-build Lighthouse.** The CI job `e2e-live` runs Lighthouse on the live build (`auth,catalogue` against the seeded API): /home, /title/okada-kings and /movies, 7 runs each after a warm-up run, on the mobile profile. The results go to the job summary and do not gate yet (`continue-on-error`). The gate stays on the mock build.

**RENDER_KEY.**
- Server-only on the web side: `lib/api/server.ts` imports `server-only`, so a client component importing it fails the build (checked by hand). The key is read from a plain variable, never `NEXT_PUBLIC_`, and CI fails if the built client files (`.next/static`, `public`) contain it.
- On the API it is compared in constant time (`hmac.compare_digest`), against every configured key, so timing reveals neither the key nor which one matched.
- Required in staging and production (32+ characters); the API refuses to start without it.
- Rotation: `RENDER_KEY_PREVIOUS` is accepted alongside `RENDER_KEY` until it is cleared (RUNBOOK). It must differ from the current key.
- Tests: a browser naming a viewer's country, IP or age ceiling, with no key, an empty key or a wrong key, is ignored. So are `X-Forwarded-For`, `X-Real-IP` and `Forwarded`, which do not move the rate limit. Both keys work during a rotation, and only the new one after it.

**Test accounts.** `python -m app.cli create-test-user <email> --password … [--name …] [--role …] [--totp-secret …] [--not-onboarded]` makes a verified account with one onboarded profile, with no email. With `--totp-secret`, two-step sign-in is already on. It is refused in production and audit-logged (`user.created_for_tests_cli`). The live specs use it for setup; `live-auth.spec.ts` keeps one real sign-up test. CI's rate-limit reset step is gone with the extra sign-ups.

## D-070 Studio direct upload: storage, checksums, sandbox, rights, quota (Increment 6)

Owner approval (2026-12-25) of the Increment 6 plan, with six additions. Where a detail was left open, the default chosen is marked *default*.

**Browse columns on wide screens** (follow-up to D-069). Cards stay near 240 px wide and wide screens get more columns: 6 from 1024 px, 7 from 1600 px, 8 from 1940 px, 9 from 2200 px. The grid stops growing at nine 240 px columns (2256 px) and is centred. Breakpoints `3xl`/`4xl`/`5xl` are in `globals.css`; the card image's `sizes` matches. Measured: 1920×1080 gives 7 columns of 248 px; 2560 gives 9 of 240 px; 3840 gives 9 of 240 px (centred); 2160×3840 gives 8 of 245 px. The fill rule (D-069) is unchanged; `browse-large-screens.spec.ts` also checks that cards stay at or below 260 px and the grid at or below 2256 px.

**Storage.** `integrations/storage` talks S3 (boto3) to MinIO locally and Cloudflare R2 in production (D-062). Two private buckets: `uploads` (source files) and `media` (renditions, Increment 7). The API signs with a public endpoint (`S3_PUBLIC_ENDPOINT_URL`, the address browsers reach) and works with the internal one (`S3_ENDPOINT_URL`). Deployed settings refuse the development keys or empty keys. The video never passes through FastAPI (rule 7).
- The `minio/minio` and `minio/mc` images are no longer published on Docker Hub. MinIO is built from source at a pinned commit (`infra/minio/Dockerfile`, `v0.0.0-20260212201848-7aac2a2c5b7c`), and the buckets are made by `python -m app.cli storage-buckets` (refused in staging and production) instead of `mc`.

**Upload flow.**
- `POST /studio/uploads` checks type (MP4, MOV, MKV, WebM), size (≤ 50 GB), the browser's reading of the file (duration, width, height), the rights declaration and the creator's quota, then opens a multipart upload in 8 MB parts with SHA-256 checksums. The same file (name and size) for the same title, by the same person, resumes its open session.
- `POST /studio/uploads/{id}/parts` takes `[{number, sha256}]` (up to 16) and returns URLs signed for exactly that checksum, valid 1 hour.
- `GET /studio/uploads/{id}` reads which parts storage holds, with each one's ETag and SHA-256. So a resume after a reload, or from another device, needs nothing kept in the browser.
- `POST /studio/uploads/{id}/complete` needs an `Idempotency-Key`. It checks every part against storage (present, ETag, exact size), compares the browser's whole-file checksum with the one recomputed from storage's part checksums, completes the upload, checks the stored size, and creates a media asset and a processing job at stage `probe`. The same key returns the same job; another key gets `UPLOAD_COMPLETED`.
- `DELETE /studio/uploads/{id}` aborts an open upload (its parts are deleted).
- Jobs: `GET /studio/jobs` (creators see their own titles only; editors, admins and moderators see all) and `POST /studio/jobs/{id}/retry` (failed jobs only; a rejected file cannot be retried: `JOB_NOT_RETRYABLE`).
- Access: editors and admins upload to any title; creators only to their own titles while draft or in review; moderators can read jobs but not upload; viewers get 403, guests 401. Start, complete, cancel, retry and each check result are audit-logged. Rate limits: 30 upload starts an hour; 12,000 part URLs an hour (about 100 GB an hour at 8 MB, so a fast connection is never held back) (*default*).
- New stage `waiting`: uploaded and checked, waiting for the encoder (Increment 7 starts from it). The mock runs the whole pipeline for previews, including a short `waiting` step; the live API stops at `waiting` until the encoder exists.
- Unfinished uploads end after 7 days (`UPLOAD_SESSION_DAYS`): the hourly beat task `uploads.expire` aborts them in storage. On R2, a bucket lifecycle rule does the same as a second line (RUNBOOK).

**SHA-256 (addition 2): per-part checksums, no reread.** R2 supports SHA-256 checksums on multipart uploads, of the COMPOSITE type: SHA-256 over the parts' SHA-256s, plus "-N". FULL_OBJECT SHA-256 is not supported. So each part is hashed in the browser just before it is sent, and its URL is signed for that checksum: storage refuses a part whose bytes differ (400), and a URL used with another checksum header fails its signature (403). The whole file's checksum is the composite. The API recomputes it from the part checksums storage verified and compares it with the browser's; storage's own composite on completion must agree too. Nothing is read back. Because storage already verified every byte, there is no separate low-priority hashing task: the file is read once in the browser, and only the sandbox probe reads it again (the parts ffprobe needs).

**Sandbox (addition 1).** ffprobe runs on untrusted input in a container (`infra/sandbox`, image `afterglow-media-sandbox:1`, Ubuntu 24.04 with FFmpeg). One container per file, with:
- no network (`--network none`) and a read-only root filesystem;
- a 16 MB non-executable tmpfs, and no file writes (`fsize=0`);
- user nobody (65534); all capabilities dropped; `no-new-privileges`;
- 64 processes, 1 CPU, 512 MB of memory and no swap;
- a 120-second limit, after which the container is killed.

The only way in is a Unix socket to a relay in the worker. The relay serves one path (`/media`), forwards only the Range header to the signed URL, and stops after 256 MB, which is far more than ffprobe needs. So the container never sees the URL's host or credentials. The worker drives the host's Docker daemon (`worker-media`, queue `media_check`) and runs no other work.

The check rejects:
- a file whose container is not the declared type: an MP4 must be ISO-BMFF and not QuickTime-branded; a MOV may be either, since many tools save MP4-branded .mov files (*default*); MKV must be Matroska; WebM must be Matroska with VP8, VP9 or AV1 video and Opus or Vorbis audio;
- a file with no video track (cover art does not count);
- a picture with no size, or a running time under 2 seconds;
- a file ffprobe cannot read.

A rejected file marks the asset `rejected` and the job `failed`, with the reason; it cannot be retried. A failure on our side (Docker, the relay, storage) fails the job with "Retry in a moment", and Retry starts the check again. On success, the sandbox's reading replaces the browser's (duration, size) and plans the per-title ladder from the real height: 240p up to the source height, at most 1080p.

**Uploader (addition 3).**
- Four parts at once, three on a metered connection.
- Each part retries up to 6 times, with backoff of 1, 2, 4… up to 30 seconds and jitter. A 403 (expired URL) gets a new URL. A refused part (other 4xx) stops.
- While the browser is offline, a part waits for the `online` event without spending attempts. An `offline` event pauses the upload, and `online` resumes it.
- Pause and Resume, and Cancel (which aborts the upload in storage).
- A reload resumes: choose the same file again, and only the parts storage lacks are sent. Leaving mid-upload asks first.
- Before uploading on mobile data, Data Saver or a 2G/3G link (`navigator.connection`), a warning shows the file size, with Upload anyway or Wait for Wi-Fi.
- One part per worker is held in memory (8 MB).

**Rights declaration (addition 4).** The file picker stays disabled until the uploader chooses "I own this film" or "I hold a licence to distribute it", and confirms. The API refuses an upload without both (`UPLOAD_RIGHTS`). The session stores the basis, the time of confirmation, a foreign key to the title's licence record, and a snapshot of that record (type, source, proof, owner, window) as it stood. The media asset carries the basis and the licence link.

**Quota (addition 5).** A creator's uploads may hold at most `UPLOAD_QUOTA_BYTES` (default 50 GB): stored sources that were not rejected, plus open uploads at their declared size. It is checked when an upload starts (`UPLOAD_QUOTA`, with how much is left). Editors and admins have no quota (*default*).

**CORS (addition 6).** The uploads bucket allows only the exact web origins (`STORAGE_CORS_ORIGINS`, or `CORS_ORIGINS` when unset), `PUT` only, the headers `content-type` and `x-amz-checksum-sha256`, exposes `ETag`, and caches preflight answers for 1 hour. `*` and non-HTTPS origins (other than localhost) are refused. `python -m app.cli storage-cors` applies it on R2. MinIO has no per-bucket CORS, so locally and in CI `MINIO_API_CORS_ALLOW_ORIGIN` is set to the same single origin.

**Live area.** `NEXT_PUBLIC_API_LIVE_AREAS=…,uploads` sends `/studio/uploads…` and `/studio/jobs…` to the API; part PUTs go straight to storage. Without it, uploads stay on the mock, which now follows the same contract (per-part signed checksums, the rights declaration, a quota, cancel, `waiting`).

**Fix found by the live CI run: a My list tap right after a page load could be lost** (Increment 4 code). When signed in, a page load syncs the device's list with the account: it confirms the session, loads `lib/account-sync`, fetches the library, then replaces the device's copy with it. A tap made before that replacement (about the first 300 ms) changed the device's list but was never pushed, and the account's copy then overwrote it. The fix has two parts:
- The watchlist store keeps an in-memory log of the viewer's own taps (`takeWatchlistEdits`) from the first tap on a page.
- The sync replays those taps item by item over the account's copy and pushes them, and also replays progress changed while the library was loading.

The taps are replayed, not the whole device list, so after a profile switch one profile's cached list never reaches another profile. Covered by Vitest (a tap while the library loads; a tap before the sync code has loaded; the replay rules) and by `live-auth.spec.ts`, which failed 2 rounds in 5 locally before the fix and passed 10 in 10 after.

## D-071 The encoder: H.264 then AV1 HLS, loudness, extras, recovery (Increment 7)

Owner requirements (2026-12-25), items 1–7. Where a detail was left open, the default chosen is marked *default*.

**Sandbox (item 1).** FFmpeg runs in the same container model as ffprobe (D-070): image `afterglow-media-sandbox:2` (adds the `encode` entry point), `--network none`, read-only root, `--cap-drop ALL`, `--no-new-privileges`, user 65534, a pid limit, `--cpus`, `--memory` equal to `--memory-swap`, `--ulimit fsize`. The source arrives read-only through the byte-budgeted unix-socket relay. The only writable place is a fresh scratch directory per run, mounted at `/out` and deleted afterwards. One container per rendition. Limits scale with the work:
- time: `SANDBOX_ENCODE_BASE_SECONDS` (300) + duration × measured encode cost per second of film for that rendition × `SANDBOX_ENCODE_TIME_SAFETY` (4);
- memory: 512 MB + decoder buffers (scaled by source pixels against 1080p) + the encoder's share (scaled by output pixels, doubled for AV1), capped at `SANDBOX_ENCODE_MEMORY_MAX_MB` (4 GB) *default*;
- output: a byte cap from the rendition's maximum bitrate × duration, plus room, and a 1 GiB per-file limit;
- a watchdog kills the container (`docker kill`) at the time or size limit; exit 137 is reported as out of memory.
The memory model came from a real failure in the 1080p measurement run: poster frames buffered 120 full-size frames and ran out of 768 MB. Posters now scale first, and their memory grows with the source.

**Ladder (item 2).** Rungs 240/360/480/720/1080, each fitted inside a 16:9 box of its height using the display size (rotation and sample aspect applied), never above the source. A source between rungs tops out at its own size when that has ≥ 1.4× the pixels of the rung below *default*. 4K stays out (D-038 flag, not built). Frame rate: the source's own (a reported rate above 120 fps is treated as a broken header and 30 fps is used). Rungs ≤ 480p run at half rate above 31 fps *default*. Keyframes every 4 s (GOP from fps, scene cuts off), so every rendition's segments align. HLS fMP4 segments of 4 s *default* (within 4–6 s). A master playlist lists every rendition with measured `BANDWIDTH` (peak) and `AVERAGE-BANDWIDTH`, `CODECS` read from the init segments, `RESOLUTION` and `FRAME-RATE`.

**H.264, then AV1 (item 2).**
- H.264: libx264, preset `VIDEO_H264_PRESET` (slow *default*). **Profile Main below 720p and High from 720p** *default*, in place of the spec's "baseline". Every device that plays HLS today decodes Main, and Baseline costs about 15–25 % more bits for the same picture on the data plans this is built for. The ladder is published as soon as H.264 is done: the title gets its media, can be published, and the catalogue cache is invalidated.
- AV1: SVT-AV1 preset `VIDEO_AV1_PRESET` (8 *default*), on the `video_av1` queue with its own worker. When it is done the master playlist is rewritten with both codecs. The player picks AV1 only where `mediaCapabilities` says it decodes smoothly (Increment 8).
- Per-title capped CRF: a CRF per rung (H.264 24 below 720p, 23 from 720p; AV1 36/34) with a cap per rung (H.264 VBV maxrate 400/700/1200/2500/4500 kbps, buffer 2× maxrate; AV1 `mbr` at 0.6× those, with `mbr-overshoot-pct=10`: SVT-AV1's default of 50 let the first measurement run average 21 % over the 1080p cap). An easy film lands well under the cap and a hard one is held to it, so the bitrate follows each title. A separate complexity probe was not built: the measurements in the Increment 7 report show the cap doing that work.

**Audio (item 3).** Every audio track (up to 8) becomes AAC stereo 48 kHz at 64 kbps (paired with 240p and 360p) and 128 kbps (480p and up) *default*. Loudness is normalised with two-pass EBU R128 `loudnorm`: I −16 LUFS, true peak −1.5 dBTP, LRA 11, linear mode, so the player's 200 % boost has headroom. A silent track is not amplified. Extra tracks are alternate renditions (`EXT-X-MEDIA`) with BCP 47 language tags (`yor` → `yo`) and names. Exactly one is the default (the source's default track, else the first).

**Extras (item 4).** Three poster frames (at 10, 50 and 80 % of the film, each the most representative frame in a 6 s window, at most 1280 px wide). A thumbnail sprite (160 px tiles, 10×10 per sheet, one every 2, 5 or 10 s by length) with `thumbnails.vtt` for scrub previews, made in the same run as the lowest H.264 rung. Written back to the title once H.264 is done: `duration_sec`, `runtime_min`, `video_width`/`video_height` of the top rung, `quality`, `media_asset_id`, `video_ready_at`. A replacement uploaded later wins, whichever finishes first.

**Progress and recovery (item 5).** A `renditions` table: one row per output (posters, each audio track, each video rung), with status, progress, size, bitrates, encode time, error. Job progress is weighted by each rendition's expected cost, written every 3 s.
- Crash: tasks are `acks_late` with `reject_on_worker_lost`, so a dead worker process hands the task back. A Redis lock per job and stage (renewed every 3 s, 120 s TTL) keeps two workers off one job. A busy job retries in 60 s. Renditions already `done` are never redone; one that was running starts again from its beginning (its storage prefix is cleared first). If a whole machine is lost, the beat task `video.recover` (every 5 minutes) queues again any job unchanged for 15 minutes that no worker holds. The broker's visibility timeout is 25 h, longer than the longest encode.
- Retry: Studio's "Retry processing" restarts the failed stage only and makes again only the failed renditions.
- Not run: the `subtitles` stage stays in the stage list for auto subtitles (no speech-to-text provider yet), but the pipeline does not enter it.

**Storage (item 6).** Everything goes to the private media bucket under `titles/{title_id}/{asset_id}/{rendition}/…` with `master.m3u8` at the asset root. Segments and init files are cached as immutable, playlists for 60 s. Nothing is public; Increment 8 serves it only through short-lived signed CDN URLs.

**Measurement tool (item 7).** `python -m app.cli encode-report <file> [--json]` encodes a file through the same sandbox and settings without touching the database. It reports encode time per minute of film for each rendition, output sizes, average and peak bitrates, and GB per hour of viewing per quality (video + audio, measured against the cap). `python -m app.cli storage-check` runs the multipart checksum flow against the configured storage (R2 in production) and exits non-zero on any failed step.

## D-072 Parallel H.264 renditions, publishing before 1080p (follow-up to D-071)

Owner decision (2026-12-25), after the Increment 7 measurements showed a 2-hour film needing about 19 hours of sequential encoding.

1. **Presets stay** x264 `slow` and SVT-AV1 preset 8: smaller files matter more than encode time.
2. **Each rendition is its own task.** `video.encode` plans a stage and queues every rendition that is not done (queue `default`, seconds of work). `video.rendition` makes one, so one job's renditions run in parallel on as many worker slots as there are:
   - `video_h264`: posters, every audio track and H.264 240p–480p with `SANDBOX_ENCODE_CPUS` (2) each, and the 720p rung with `SANDBOX_ENCODE_720P_CPUS` (4; owner follow-up 2026-12-26: it is the last rung publishing waits for);
   - `video_h264_hd`: the H.264 1080p rung, `SANDBOX_ENCODE_HD_CPUS` (8);
   - `video_av1`: the AV1 rungs, `SANDBOX_ENCODE_CPUS` each, low priority.
   CPUs are capped at the worker's own count (a 4-CPU host runs the 1080p rung on 4). x264 threads and SVT-AV1 `lp` follow the container's CPUs, and the memory limit grows a little with each extra thread.
3. **Published before 1080p.** Once the posters, every audio track and the H.264 rungs up to 720p are done, the master playlist is written and the title is published (`video_ready_at`, duration, size). When 1080p is done it is added to the master playlist and the title's size and quality are updated. AV1 starts only when every H.264 rendition is done, and joins the master playlist when its whole ladder is done (a player that chooses AV1 gets every rung). `GET /studio/jobs` carries `published`.
   - Concurrency: every rendition has its own Redis lock (a copy of a task finds it locked and does nothing). The step after each rendition (`advance`) runs under the job's row lock and writes the master playlist only when what it lists has changed (its SHA-256 is kept on the asset). A rendition queued in the last hour is not queued again. The stalled-job sweep plans a job again only when none of its renditions is locked.
   - Lock order, everywhere a transaction touches the job: job row, then asset, then title, then renditions. CI caught a deadlock between a finishing rendition (rendition, asset, then job) and `advance` (job, then asset); every path now takes the job's row first, the Studio retry included.
   - Owner follow-up (2026-12-26): every job and rendition transaction (planning a stage, starting, progress, finishing, failing, `advance`, the Studio retry) runs inside `retry_conflicts` (`app/core/retry.py`): a transaction Postgres aborts with `deadlock_detected` (40P01) or `serialization_failure` (40001) is run again from the start, at most 5 times, with a jittered back-off from 50 ms. Each retry is a warning in the log, and giving up is an error. Every such transaction is safe to repeat: it changed nothing, and the master playlist it may store is the same bytes. The retry is a safety net, not the fix: the lock order is.
   - `tests/test_video_stress.py`: four uploads of one title (sharing its row), each with posters, two audio tracks, four H.264 and four AV1 rungs. Every rendition is started at once with an instant stand-in for FFmpeg (real Postgres, Redis, storage and probe), then each job is reset and the whole run repeated: 3 rounds in the suite, 20 in a CI step of its own. It fails on any lock conflict the retry logs and on any rise in Postgres' deadlock count. Checked against the old lock order: it fails in the first round with real 40P01 deadlocks (and the retry recovers every job).
   - A failed rendition fails the job. Renditions already running finish; ones not yet started wait for the retry, which queues what is left.
4. **Measured** with `encode-report`, which now gives each rendition its pipeline CPUs and projects a `--film-minutes` film (default 120) with one worker slot per rendition: hours to publishable, to all H.264 and to complete, and CPU-hours. Measured on a synthetic 60 s 1080p source (Xeon 2.1 GHz, 4 CPUs; x264 slow, SVT-AV1 8), projected to a 120-minute film with one slot per rendition. Second measurement (2026-12-26) with the 720p rung on 4 CPUs:
   - publishable (posters, audio, H.264 240p–720p): **1.15 h**, set by the 720p rung (34.4 s per film minute on 4 CPUs, 58.6 on 2: ×1.70). The first measurement, with 720p on 2 CPUs, gave 1.95 h;
   - H.264 1080p: 2.25 h on 4 CPUs (measured, 67.5 s/min). On 8 CPUs **about 1.5 h, projected** from the measured 2→4 CPU scaling of that rung (×1.51), so all H.264 is done after about 1.5 h;
   - complete with AV1: 6.1 h measured (1080p on 4 CPUs), **about 5.3 h** with 1080p on 8 (AV1 1080p, 115.5 s/min, is the longest step: 3.85 h);
   - CPU-hours per film: H.264 18.8 (1080p on 4 CPUs; about 21.7 on 8, since doubling CPUs does not halve the time) + AV1 18.3 = **about 37–40**;
   - run-to-run noise on this shared machine: renditions whose settings did not change came out up to 14% apart between the two measurements (AV1 1080p 134.6 → 115.5 s/min), so read these as ±15%.
   One job uses up to 5 slots of 2 CPUs, one of 4 and one of 8 for H.264, then 5 of 2 for AV1. With fewer slots the renditions queue and the times grow.
5. **Future option, not built: chunked parallel encoding.** Split a rendition into chunks at keyframe boundaries (for example 2–5 minutes, cut on the 4 s GOP grid so segments still align), encode the chunks on many workers, then join the fMP4 segments into one playlist. It would bring a long film's wall-clock time down to roughly one chunk's encode time, at the cost of a slightly worse VBV/CRF start at each chunk boundary, more sandbox runs and a join step to verify (continuous timestamps, no duplicate segments). Worth building if time to publishable has to drop below about an hour for full-length films.

## D-073 Auto subtitles: faster-whisper in the sandbox, reviewed in Studio (Increment 7b)

Owner decision (2026-12-26): self-hosted faster-whisper, CPU, model size configurable, behind `integrations/stt`; output is an "auto draft" until reviewed in Studio; creators can upload their own `.srt`/`.vtt`; the model is pinned to an exact Hugging Face revision, its SHA-256 checked and baked into the sandbox image at build time; no model downloads at run time and the sandbox keeps no network.

1. **Engine and image.** faster-whisper 1.2.1 (CTranslate2, int8 on CPU) is installed in the media sandbox image `afterglow-media-sandbox:3` from `infra/sandbox/stt-requirements.txt` (every package pinned with its hash, `pip --require-hashes`). The models come from `infra/sandbox/whisper-models.lock`: one exact revision per size (tiny `d90ca5fe…`, base `ebe41f70…`, small `536b0662…`, medium `08e178d4…`, all from the `Systran/faster-whisper-*` repositories) and the SHA-256 of each of the four files; the build runs `sha256sum -c` and fails on any difference. `WHISPER_MODELS` (build arg, default `small`) chooses which sizes go in; `STT_MODEL` (default `small`) chooses which one runs, and a model that is not in the image fails the track with "the model … is not in this image". Hugging Face is reached only by `docker build`. The image is 2.45 GB with `small` (0.75 GB without speech-to-text).
2. **Sandbox run.** Same isolation as the encoder (D-071): `--network none`, read-only root, no capabilities, user 65534, the film through the read-only relay with a byte budget, `/out` for scratch. `SANDBOX_STT_CPUS` (4) and `SANDBOX_STT_MEMORY_MB` (4096); the time limit is `SANDBOX_STT_BASE_SECONDS` + track seconds × `SANDBOX_STT_SECONDS_PER_AUDIO_SECOND` × `SANDBOX_STT_TIME_SAFETY`. The sandbox prints only JSON (segments with words and timings, the detected language and its probability); the worker validates it strictly (`integrations/stt.parse_transcript`) and builds the cues itself (`modules/subtitles/cues.py`: at most 2 lines of 42 characters, 1–7 s per cue, breaks at pauses ≥ 1.2 s and sentence ends). A transcript that stops short of 0.9 × the track (less 1 s) fails as "the audio track ended early".
3. **Provider interface.** `integrations/stt.SpeechToText` (`transcribe(source, size, audio_index, language, duration) → Transcript`). `STT_PROVIDER=sandbox` is the only one built; a paid API is a second implementation of the same protocol, chosen by setting.
4. **When it runs.** When the encoder queues a job's renditions it also plans one track per audio track of the cut (a no-op once they exist) and queues each on the `subtitles` Celery queue beside the encode: no pipeline stage waits for it and a failure never fails the job (the reserved `subtitles` job stage is dropped by migration 0007). `subtitles.recover` (beat, 5 min) re-queues tracks left queued or running by a lost worker; a per-track Redis lock stops two runs.
5. **Languages.** The audio track's BCP 47 tag is passed to Whisper. Nigerian Pidgin (`pcm`) is transcribed as English (Whisper has no Pidgin), kept tagged `pcm` and labelled as such; Igbo is not supported by Whisper, so its track is `skipped` with the reason, and a creator can upload or write one by hand. Untagged audio (`und`) is detected, and the track's language and label take the result.
6. **Review.** Tracks are `queued → running → draft` (or `failed`, `skipped`); `draft → ready` only when an editor (or the title's creator) approves a specific version. Drafts are never served (Increment 8 serves `ready` tracks only: uploads as official, reviewed auto tracks as reviewed). Each save carries the version it was made on, so a stale save answers `SUBTITLES_CHANGED`; a save on a `ready` track is itself a review and is live at once. Ready auto tracks can be withdrawn to draft, not deleted. Each ready version is written to storage as an immutable `{prefix}/subtitles/{track}-v{version}.vtt`.
7. **Uploads.** `.srt` or `.vtt`, ≤ 2 MB, UTF-8/UTF-16/Windows-1252, tags and entities stripped, cues checked against the cut's duration; ready at once; a second upload of the same language replaces the first (version + 1).
8. **Speed** (Xeon 2.1 GHz, 4 CPUs, a 5-minute speech clip, int8): `tiny` 28.5 s (0.095 s per audio second), `small` 121.1 s (0.40 s per audio second). A 2-hour film: about 48 min with `small`, 11 min with `tiny`, on one 4-CPU slot, alongside the encode. CI uses `tiny`.
9. **Later, not built:** on-demand machine translation (spec 7.4) after Increment 8; per-speaker cues; Igbo.
10. **Also fixed:** `docker-compose.yml`'s `worker-video` listened on `video_h264` without the Docker socket it needs and is removed; the `media-worker`-based `worker-subtitles` runs `-Q subtitles -c 1`.

## D-074 Speech-to-text evaluation command (follow-up to D-073)

Owner request (2026-12-26): a command that, given clips and reference transcripts, reports word error rate per language for each installed model; public speech with a clear licence until the owner supplies real clips.

1. **Command.** `python -m app.cli stt-eval FOLDER [--model SIZE] [--json]`. The models come from the sandbox image itself (`transcribe --list-models`, `Sandbox.stt_models()`), so it measures exactly what ingest runs. Each clip goes through ingest's path: private storage, probe, `SandboxWhisper` with the language mapped as for audio tracks. Format and scoring: `docs/STT_EVAL.md` (WER over all of a language's clips, after NFC, case folding and punctuation removal; also reported without diacritics; seconds of work per audio second; the worst clips). Code: `app/modules/subtitles/evaluate.py`.
2. **Interim data.** No public-domain Yorùbá, Hausa or Igbo speech with a clear licence was found. FLEURS (CC BY 4.0, Google) is used instead, pinned to one dataset revision; `stt-eval-sample` downloads it and writes its source and licence into the manifest. It is read speech, not film dialogue, so it is a lower bound on difficulty. The clips are not committed to the repository.
3. **Results** (10 clips per language, `docs/STT_EVAL.md`): English WER 0.11 with `base` and `small`, 0.20 with `tiny`. Hausa 0.85–1.03, Yorùbá 1.08–1.52: not usable at these sizes. Igbo is not supported by Whisper. The default `STT_MODEL=small` stays (best on English and Hausa). Auto drafts in Yorùbá and Hausa need heavy editing, and the review step keeps them from viewers. Re-run with the owner's clips and with `medium` before changing the default.
4. **Tests.** `tests/test_stt_eval.py`: normalisation, alignment counts, manifest checks, a full run against the real sandbox.

## D-075 Playback: path tokens at the edge, sessions, stream limit, QoE (Increment 8)

Owner requirements (2026-12-26): signed access for HLS that is scoped to the title and asset and refreshes silently mid-film; the catalogue's availability rule plus account state; DRM titles refused on the web; first frame under 2 s on 4G; data modes from video and audio bitrates with Data Saver capped at 360p; resume across devices; approved and uploaded subtitles with the language remembered; a concurrent stream limit (default 2); QoE metrics stored for Studio; the temporary /watch TBT cap removed.

1. **Path tokens, not per-segment calls.** `POST /api/v1/playback/{title}` answers with a token. Media URLs are `{MEDIA_PUBLIC_URL}/m/{token}/titles/{title}/{asset}/{file}`. The token is `b64url(payload).b64url(HMAC-SHA256(secret, b64url(payload)))`, with payload `{"v":1,"k":kid,"p":"titles/{title}/{asset}","s":session,"e":expiry}`. Every playlist uses relative URIs, so each segment inherits the token from its playlist's path: the edge checks one HMAC per request, with no API call and no per-segment signature. A token opens only its own title and asset. Keys are `kid:secret` pairs (`MEDIA_TOKEN_KEYS`, the first signs, all verify), so keys rotate without a cut. The API and the edge share the list. Deployed environments refuse the dev key and secrets under 32 characters.
2. **The edge** (`infra/media-edge/`): one rule set (`edge.mjs`) run as a Cloudflare Worker over the R2 media bucket (`worker.mjs`) and as a dependency-free Node server over MinIO locally, in Compose and in CI (`server.mjs`, SigV4 reads, the bucket stays private). It refuses forged, expired or unknown-key tokens, other prefixes, `..`, and types outside HLS/fMP4/VTT/JPEG. It supports Range, HEAD and CORS preflight for the web origins. Playlists are `private, max-age=0`; other files may be cached for at most the token's remaining life (up to 1 h). Storage gets 30 s to start answering; a body then streams at the viewer's pace. A shared test vector checks that the Python signer and the JavaScript verifier agree.
3. **Silent refresh.** The player heartbeats every `PLAYBACK_HEARTBEAT_SECONDS` (60) and gets a new token (`PLAYBACK_TOKEN_SECONDS`, 900) long before the old one ends. hls.js's loader writes the latest token into every request. A request the edge refuses (401/403, say after the device slept) renews the token with an immediate heartbeat and is sent once more inside the loader. hls.js never sees the error: no rendition switch, no new session, no message. Without this, hls.js answered a 403 by dropping to a lower rendition. iOS Safari's own HLS cannot rewrite URLs, so it asks with `engine: "native"` for one token covering the film plus 1 h (8 h at most). There, revoked rights stop playback through the heartbeat, not the edge.
4. **Authorisation** (`playback.service.authorise`), in order:
   - `catalogue.require_available` (published, licence window, territory, age rating for the profile; the same rule as the catalogue);
   - DRM titles refused (`DRM_REQUIRED`, naming the Android app);
   - a profile chosen;
   - account state: guests only where `guest_playback` is allowed, email verified, an account set for deletion signed out;
   - a published cut.

   Every heartbeat authorises again. A title that leaves the territory, changes rating or loses its licence ends the session within one heartbeat (`refused`), and the player shows why.
5. **Per-codec masters.** The encoder writes `master_h264.m3u8` and, once the AV1 ladder is complete, `master_av1.m3u8` (plus the combined `master.m3u8`). The player picks AV1 only where MediaCapabilities reports smooth, power-efficient decoding (D-071).
6. **Startup.** `/watch` preconnects to the edge. The session answer carries a poster from the encode (shown at once) and the ladder with measured bitrates. The playback request, the codec check and the hls.js download run in parallel. hls.js starts at the rung the network hints pick: Data Saver 300 kb/s, 2G 150 kb/s, 3G 400 kb/s, otherwise downlink × 0.7 clamped to 150–900 kb/s (900 kb/s on 4G with no downlink figure). So the first segment is 240p or 360p, never higher, and ABR climbs from the measured bandwidth within a few segments. The cap exists because the hint can overstate the connection: a first test started at up to 720p (6 Mb/s cap) and raised /watch TBT on CI's simulated slow 4G from 167 ms to 265 ms (the larger first segments pushed hls.js's work past the old Time to Interactive); with a 480p cap it was still above the previous build locally, with 360p it matched it. `startFragPrefetch` fetches the first segment while the playlist is parsed. Measured cold (no HTTP cache, fresh browser) on the live stack, 5 runs each, on CI with the 360p start cap: Chrome's Fast 4G 1.44–1.54 s to the first frame (median 1.45 s, gated under 2 s); Slow 4G (1.6 Mb/s, 150 ms) median 6.0 s, reported only (the app's own JavaScript dominates there).
7. **Data modes.** Every rung's cost is its video plus its audio group, as the master playlist lists it (128 kb/s audio above 360p, 64 kb/s at 360p and below). The Quality menu's GB/h figures and the caps use those. Data Saver caps at 360p.
8. **Stream limit.** `PLAYBACK_STREAM_LIMIT` (2) per account, held in a Redis sorted set per user, claimed atomically by a Lua script at start and on every heartbeat. A stream with no heartbeat for `PLAYBACK_STALE_SECONDS` (180) stops counting. Over the limit: 409 `STREAM_LIMIT`, whose message names the devices and titles ("You're already watching on 2 screens: Chrome on Android (Title), …"), with Try again. A closing page sends its end as a beacon (`navigator.sendBeacon`, `text/plain`: no CORS preflight can hold it back; the session key in the body is the proof, so it needs no CSRF), freeing the screen at once. The API reads that body as JSON whatever its content type.
9. **Resume.** The session answer carries the profile's server-side position (`watch_progress`). Progress is saved through the library sync (D-065), so another device resumes there and Continue watching updates. The URL's `?t=` wins over both.
10. **Subtitles.** Only `ready` tracks are served: creator uploads as `official`, approved auto tracks as `reviewed`. Each is an immutable VTT under the token's prefix. The profile's choice (a language or `off`) is saved with `PUT /me/playback-preferences` and is the default on every device. On-demand translation has no provider yet: live sessions list no translatable languages (the mock keeps the flow).
11. **QoE.** Heartbeats and the end carry numbered batches (idempotent by `seq`): codec, startup ms, start and top heights, seconds played and rebuffering, stall count, bits played (capped), errors (at most 20 stored). They land on `playback_sessions` (migration 0008), indexed by title and by user and time, for a Studio dashboard later. Rebuffering ratio = rebuffer ÷ (played + rebuffer); average bitrate = bits ÷ played.
12. **/watch TBT.** The temporary 300 ms /watch entry is removed from `lighthouserc.json`: /watch is held to the 200 ms default. CI median 138 ms (7 runs) after the start cap in item 6. Before the cap, CI measured 265 ms, then 262 ms on re-measure.
13. **Not built:** a Studio QoE dashboard (data only); DRM; on-demand translation; per-episode cuts (episodes answer `VIDEO_NOT_READY` until episodes have their own uploads).

## D-076 Increment 8 follow-ups: auto-draft languages, slow starts, paused screens, schedule

Owner decisions after Increment 8 (approved with the 360p start cap).

1. **Auto drafts per language.** On for English and Nigerian Pidgin, off for Yorùbá and Hausa (`STT_AUTO_DRAFT_OFF=yo,ha`, read by the subtitles worker; any ISO 639-1/-3 codes). Measured WER (docs/STT_EVAL.md): English 0.11 with `small`; Hausa 0.85 to 1.03 and Yorùbá 1.08 to 1.52 with every model, so a draft would cost more to correct than to write. A track tagged in an off language is not transcribed: it is `skipped` with "Auto subtitles are off for {language}: speech-to-text is not accurate enough in it yet. Upload subtitles for this language." An untagged track is still identified first; heard as an off language, it is skipped the same way and keeps no cues. Studio shows that message with an **Upload subtitles for this language** button that opens the upload form with the language filled in; once an upload covers the language the button gives way to "Your uploaded subtitles cover this language." The setting is also checked when a queued track starts, so a retried or re-queued track in an off language is skipped, not transcribed. Turning a language back on affects new ingests only: tracks already skipped stay skipped (re-run by re-uploading the cut). Igbo has no Whisper model, so it is unsupported (skipped) whatever the setting.
2. **Slow networks.**
   - Start: when the hints say slow-2g, 2g or 3g, or a link measures under 2 Mb/s down or 250 ms round trip (Chrome's Slow 4G profile reports `4g` at 1.55 Mb/s), the start estimate is 400 kb/s, which picks 240p on both the sample and the real ladder (360p peaks at about 0.55 Mb/s and 0.76 Mb/s with audio, over 0.95 × 400 kb/s). 2g/slow-2g stays at 150 kb/s, Data Saver at 300 kb/s.
   - Segments: the first segment of every H.264 rung is 2 s, then 4 s. One keyframe is forced at 2 s by time (`-force_key_frames 2`), x264 counts its GOP again from it, so keyframes fall at 0, 2, 6, 10 s on every rung at any frame rate (full or half rate) and segments stay aligned. FFmpeg's `hls_init_time` cuts every VOD segment at the initial length, so it is set only on video, where keyframes alone decide the cuts.
   - Not changed: audio keeps 4 s segments (no keyframes to steer FFmpeg's cuts, and a 4 s segment at 64 kb/s is 32 KB, smaller than the 2 s 240p video segment). The AV1 ladder keeps even 4 s segments: SVT-AV1 in the sandbox's FFmpeg 6.1 ignores forced keyframes (checked: keyframes stay at 0, 4, 8 s). AV1 is served only to devices that decode it well, which are rarely on the slowest links. Revisit with FFmpeg 7.
   - Peak: the short first segment opens on a keyframe, so it is left out of the rung's measured peak (BANDWIDTH), as a very short last segment already was; its rate is still bounded by the encoder's VBV cap. Without this, 360p would measure over the 900 kb/s start cap and fast links would start at 240p.
   - Sample media for the mock build (`scripts/make-sample-media.mjs`) is unchanged: it does not go through the pipeline and is not used for the first-frame measurement.
   - Measured on CI (cold, 5 runs, `live-playback.spec.ts`, commit 01049505): Slow 4G first frame median **4.71 s** (4.56–5.08 s), down from 6.0 s (5.98 s) before the 240p start and 2 s first segments; Fast 4G median 1.52 s (1.48–1.58 s), still under the 2 s gate.
3. **Paused screens.** A stream paused for `PLAYBACK_PAUSED_RELEASE_SECONDS` (default 1200, at least two heartbeats) gives its slot back: heartbeats carry `playing`; the first paused heartbeat records when the pause began (`streams:paused:{session}` in Redis, expiring), and once the pause is long enough the heartbeat releases the slot and answers `holds_screen: false` with a fresh token, so the session stays open. Pressing play then holds the picture until a heartbeat with `playing: true` has claimed a slot: it plays on, or, if the account's screens were taken meanwhile, the player shows the limit message (409 `STREAM_LIMIT`, the session ends). A heartbeat while playing clears the pause.
4. **Scheduled episode uploads and playback** are **Increment 9b**, right after Increment 9 (Movie Circles): per-episode cuts (an upload targets an episode; each episode gets its own media asset and ladder), a publish time per episode and per title (`scheduled` status, published by the beat scheduler at the time, rights windows still apply), and playback of episodes through the same session flow. Until then episodes answer `VIDEO_NOT_READY` (D-075 item 13).
5. **/watch headroom.** /watch is at 165.6 of 166 KB after these follow-ups. Increment 9 loads all Movie Circle and reaction code on /watch lazily, after the player starts, and does not raise the cap.


## D-077 Movie Circles and reactions: rules, realtime, moderation, live data (Increment 9)

Owner requirements (2026-12-26): comments pinned to film time, shown only up to the viewer's position, with "show all" after finishing; WebSockets over Redis pub/sub with reconnect backfill, a polling fallback and slower updates under Data Saver; rate limits, profanity and spam filters, report and hide, Studio moderator tools, blocking; circles off by default on kids profiles; the reaction heat bar, "watching now" and Moments from real data; a 1,000-viewer load test with message latency p95.

1. **Tables** (migration 0009): `circle_comments` (title, episode, `movie_time_sec`, thread `scene` | `after_credits`, visibility, spoiler, status `visible` | `held` | `hidden`, fingerprint), indexed on `(title_id, episode_id, thread, movie_time_sec)`; `circle_likes`; `circle_reports` (one per reporter and comment); `reaction_bins` (counts per emoji per 10 s of film); `user_blocks` (with the label the blocker saw: a name or "Anonymous viewer"); `circle_bans`; and `profiles.circles_enabled`.
2. **The window.** `GET /circles/{title}?from&to` returns comments in at most 5-minute windows (200 items), never past the viewer's position. The rest is a count: "N comments later stay hidden". Spoiler-flagged comments arrive marked and the client blurs them until tapped. **Show all** (`all=true`) and the "After the credits" thread need the viewer to have finished: their progress is marked finished or past 90 % of the runtime, or they pressed "I've finished" (`finished=true`, the client's own claim, which only unlocks reading for that viewer). Otherwise 403 `CIRCLE_LOCKED`. Posting into "After the credits" needs no unlock: what someone writes there is still hidden from viewers who have not finished.
3. **Visibility modes** follow the account setting (Private default, Anonymous, Public). Private comments are only ever returned to their author. Anonymous ones carry "Anonymous viewer". Every author is an opaque per-title HMAC (`a_…`); the user id never leaves the API.
4. **Who may write.** Only signed-in, email-verified accounts with a profile, not set for deletion and not banned. Guests read only (D-015). The title must pass `catalogue.require_available` for the viewer (territory, licence window, age rating for the profile), the same rule as playback.
5. **Kids profiles.** `circles_enabled` is null by default, meaning circles are on for adult profiles and off for kids. The profile editor has a Movie Circles switch. Turning a profile into a kids profile (or back) resets the choice to that default. With circles off, the API answers 403 `CIRCLES_OFF` and the WebSocket refuses the channel.
6. **Filters** (`circles/filters.py`), on the server, before storage:
   - links;
   - five or more repeated characters;
   - more than three @mentions;
   - a built-in list of slurs and profanity, plus `CIRCLE_BLOCKED_WORDS` (comma-separated). Matching is after Unicode folding and leetspeak mapping, with spacing tricks collapsed ("f u c k"), and masking with `*#$%` standing for one or two letters ("f*ck1ng").
   - **Duplicates:** the same text from the same account within 10 minutes is refused. Digits are ignored in the fingerprint, so "number 1" and "number 2" count as the same comment, since counting is a common spam pattern.
7. **Rate limits.**
   - Slow mode: one comment per `CIRCLE_SLOW_MODE_SECONDS` (5) per account and title (429 `SLOW_MODE` with `retry_after_sec`).
   - `CIRCLE_COMMENTS_PER_HOUR` (30) per account.
   - Reactions: 40 a minute.
   - Reports: 20 an hour.
   - Blocks: 30 an hour.
   - Window reads: 120 a minute.
   - Polling: 30 a minute.
8. **Reports and holds.** A comment reported by `CIRCLE_REPORT_HOLD` (3) different people is held: it disappears from everyone's circle except its author's until a moderator looks. Reasons are spoiler, abuse, spam or other, with an optional note.
9. **Blocks.** "Block this person" on any comment hides all their comments from the blocker, in windows, polling and live delivery, without saying who they are (the block's own id is an HMAC). Settings → Privacy lists blocked people (by the label seen) with Unblock.
10. **Studio moderation** (`/studio/moderation/comments`, `/bans`, moderator or admin role).
    - The queue has three views: reported, held and hidden. Each item shows the title, film time, text, author display name (never an email), report reasons and counts, and notes.
    - Actions are Hide (removed from every circle at once, and a `removed` event is sent live), Restore and Dismiss reports.
    - A moderator can pause an author's posting for 1–365 days (403 `CIRCLE_BANNED` with `details.until`) and lift the pause.
    - Every action is in the audit log (`circle.comment.hide|restore|dismiss`, `circle.ban`, `circle.unban`).
    - Community reports (groups, reviews, people) stay in the same page's second section, on the mock until Increment 11.
11. **Realtime transport.**
    - One WebSocket at `/api/v1/ws`. The client subscribes per channel (`circle:{title}`) with its position, its last event id and `rate: "low"` under Data Saver.
    - Each event is appended to a Redis Stream `rts:{channel}`, trimmed to `REALTIME_BACKLOG` (500), and published on `rt:{channel}`.
    - One Hub per API process holds one pub/sub connection and fans events out to its sockets, each through a bounded queue (256). A socket that falls behind is closed with 1013 and backfills on reconnect, so one slow phone cannot stall the rest.
    - Reconnects use exponential backoff with jitter. A reconnect replays what was missed after the last id (up to 200 events). If the stream was trimmed past it, the server sends `resync` and the client reloads the window. A gap is declared only when the stream really was trimmed.
    - Live delivery is filtered for each viewer: no comment more than 30 s past their position (the client reports it every 5-minute window step), none by people they blocked. Delivered events carry no account data.
    - **Data Saver:** events are batched into one frame every 15 s, and reaction bursts are left out (the totals still update).
    - **Polling fallback:** after 3 failed connects, or straight away on 2G, the client polls `GET /circles/{title}/events?since&at` every 5 s (15 s under Data Saver). It stops as soon as a socket opens.
    - **Security:** the Origin must be a CORS origin or `PUBLIC_WEB_URL`; requests without an Origin, which are not browsers, are allowed. Identity comes from the session cookie. Limits: 40 client frames per 10 s, 1 KB per frame, 4 channels per socket. Unknown channels are refused.
    - Without the `circles` live area the client keeps the in-page mock bus.
12. **Reactions.** Taps are batched client-side and sent with the film time. The server stores them in 10 s bins for the heat bar. It also adds them to a Redis hash flushed every `REALTIME_REACTION_FLUSH_MS` (2000, at least 250) as one `reactions` event per title, so a scene with 1,000 people tapping makes one message every 2 s, not 1,000. The client floats at most 6 emoji per burst.
13. **Live data on Home and the title page.**
    - **Heat bar:** 48 bars from the reaction bins, empty below 20 reactions in total so a handful of taps doesn't read as a pattern. Up to 3 peaks (at least 60 % of the highest bar, with neighbouring bars merged), labelled gasp 😱, laugh 😂, cry 😭 or cheer.
    - **Watching now:** playback sessions mark a Redis sorted set at start and on every heartbeat, unmark at the end, and stale entries are dropped after `PLAYBACK_STALE_SECONDS`.
    - **Moments happening now:** the scenes with the most reactions in the last 5 minutes across titles (8 at most), filtered to titles the viewer may see.
    - These rows were empty in live mode until now.
14. **Account export** includes the account's circle comments, likes, reports and blocks.
15. **Bundles.** All circle and reaction code on /watch stays lazy, and /watch is unchanged at 165.6 KB (cap 166). The Studio moderation section and the blocked list are separate chunks, the list loaded only when opened.
16. **Load test** (`infra/loadtest/circles_ws.py`): 1,000 guest viewers on one title, 20 signed-in posters, one API process (uvicorn, one worker), Redis 7, Postgres 16. The client ran on the same 4-CPU machine, so both shared the CPU. Latency is from just before the POST to arrival at each viewer.
    - At 2 comments/s for 60 s: 120 of 120 comments posted, 120,000 of 120,000 deliveries; p50 76 ms, **p95 115 ms**, p99 142 ms, max 473 ms.
    - At 4 comments/s, the most 20 posters can post under 5 s slow mode: 71 of 120 posted (49 refused with `SLOW_MODE`, as designed); 71,000 of 71,000 delivered; p95 135 ms, p99 309 ms.
    - The 1,000 sockets connected in 4–5 s with none failing.
17. **Not built:** circle comments for episodes are stored by `episode_id` but episodes have no playback until Increment 9b; translation of comments; a Studio dashboard for circle activity; slow mode set per title by moderators (one global setting for now).

### D-077 additions (owner, 2026-12-26: Increment 9 approved)

18. **Lighthouse gate on the real-API build (option a).**
    - CI gates `/home`, `/title/okada-kings`, `/movies` and `/watch/okada-kings` on the live build (seeded catalogue, with the `auth`, `catalogue`, `playback` and `circles` live areas on). TBT ≤ 200 ms (≤ 150 ms for `/movies`), with the other assertions of the mock config. Each route gets 7 runs and the median, after a discarded warm-up run, with one re-measure if it fails (`pnpm lighthouse:live`, `lighthouserc.live.json`).
    - The CI live build also lists the `uploads` and `subtitles` areas. Those only switch `/studio/...` calls, so the four gated routes behave as with the owner's list.
    - The mock build still runs on every push as a report only (`pnpm lighthouse:mock`). The temporary 300 ms cap for `/watch` on the mock build is gone.
    - `/watch/okada-kings` plays a real cut. The live job encodes a 20 s 640×360 sample with ffmpeg and runs it through the normal pipeline with `python -m app.cli sample-cut okada-kings <file> --wait 600`. This operator command is refused in staging and production, stores the file as an upload with an audit entry (`upload.sample_cut_cli`), and waits until the asset is published.
    - Two changes came from measuring /watch on the live build:
      - hls.js now gets `workerPath` (a versioned copy of `hls.worker.js` in `/vendor/`, copied at build time and cached as immutable). Without it, the ESM build demuxes on the main thread.
      - While the stream starts, the title's own art is server-rendered where the picture will be, behind the spinner, instead of a black screen. It is a 16:9 frame a little taller than the video's poster, never the whole screen. Chrome skips full-screen images as backgrounds, so the poster used to become the largest paint after the JS, the playback call and the edge had all finished (CI: LCP 2.78 s, then 2.85 s on the re-measure, over the 2.5 s budget, while TBT passed at 100 ms and 118 ms). With the frame, the art is the largest paint (local simulated LCP about 0.91 s, down from 2.3 s).
19. **Blocked words in Studio.**
    - Table `circle_blocked_words` (migration 0010). Columns: `word` (normalised, primary key), `kind` (word or phrase), `language`, `starter`, `added_by` and `created_at`.
    - The filter merges three sources: the built-in list, `CIRCLE_BLOCKED_WORDS` from the environment, and the table. The first two are fixed and shown as such in Studio. Starter and Studio rows can be removed.
    - Moderators and admins can list, add and remove words, and test sample text with an optional candidate word. Adding and removing are audit-logged (`circle.blocked_word.added`, `circle.blocked_word.removed`); a test changes nothing.
    - Each API process caches the merged list. A random version key in Redis changes on every edit and is checked before each comment, so an edit applies to the next comment everywhere. The cache is also re-read at least every 5 minutes.
    - The migration seeds a starter list of common Nigerian Pidgin and Yorùbá insults. The list lives only in the code (`app/modules/circles/starter_words.py`) and the database, and is deliberately not repeated in any public document. The mock carries no copy.
20. **Realtime connection caps.**
    - Each signed-in account may hold `REALTIME_CONNECTIONS_PER_ACCOUNT` (5) open sockets across devices and tabs. Guests may hold `REALTIME_GUEST_CONNECTIONS_PER_IP` (10) per network address.
    - Places are leases in a Redis sorted set per account or per address, taken atomically by a Lua script, renewed every 30 s and lapsing after 90 s, so a crashed process frees its places. The address is stored only as an HMAC.
    - A socket over the cap is accepted, sent an `error` frame with `CONNECTION_LIMIT_ACCOUNT` or `CONNECTION_LIMIT_IP` and the limit, and closed with code 4429. The web client switches to polling at once and tries a socket again after a minute.
    - A signed-in viewer counts against the account cap, not the guest cap of their network, so one shared address (a campus, a mobile carrier's NAT) does not lock out signed-in people.
    - The 1,000-viewer load test raises the guest cap for its run (RUNBOOK).

## D-078 /watch first-load bundle: what is in it, and 4.7 KB freed (before Increment 9b)

Owner request (2026-12-27): /watch was at 165.9 of 166 KB gzipped. Report what its first load holds and free at least 3 KB without raising the cap. Lazy-load what the first frame does not need (settings, subtitle and data-mode menus, stream-limit and error screens, QoE batching), and keep party and episode code lazy from the start.

1. **What the first load held** (mock build, 11 files, 165.9 KB). Sizes per source file were estimated by splitting each chunk's gzipped size across its source map in proportion to generated bytes.
   - React DOM: 63.7 KB. The Next client runtime (app router, RSC client, polyfills): about 58.6 KB, of which `next/link` was 2.5 KB. The React Server Components client: 6.6 KB. React and scheduler: 3.3 KB. The Turbopack runtime: about 8 KB.
   - Our own code: about 24 KB.
     - `Player.tsx` 6.5 KB and `WatchView.tsx` 2.7 KB.
     - The API client 2.5 KB and `useStream` 1.5 KB.
     - `PlayerIcon`, `SeekBar`, `Icon` and `PlayerSocial` about 1 KB each.
     - The progress store 0.8 KB and the QoE collector 0.7 KB.
     - The rest is stores, hooks and small helpers, each under 0.7 KB.
   - The settings, captions, audio and data-mode menus were already lazy (`PlayerMenus`), preloaded after load, and so was all Movie Circle and reaction code (`PlayerSocial` loads its parts on demand).
2. **Moved out of the first load:**
   - The next-episode card, the end screen, the stopped screen (stream limit or a refusal mid-film) and the failed-stream screen are now `PlayerScreens`, lazy, and preloaded after load with the menus so they still appear offline.
   - Everything /watch shows when it cannot play is now `WatchProblem`, lazy, and preloaded after load: sign up to watch, choose a profile, refusals (region, screens, DRM, email, not ready), the age limit, and errors.
   - QoE batching: a small recorder stays on the first load. It stamps each event and queues it. The collector loads after the page has, and replays the queue with the original times, so startup time and rebuffering are exact. A unit test checks that the recorder's batch equals that of a collector present from the start.
   - `next/link`: the player's back button uses `RouterLink`, a plain anchor that navigates with the router on an ordinary click. The route error boundary (`app/error.tsx`, on every route's first load) now uses a plain anchor, which also leaves a broken page's state behind. Links inside the lazy screens still use `next/link`.
3. **Result:** /watch is 161.2 KB (cap 166, unchanged), 4.7 KB below before and 4.8 KB under the cap. Our own code is now about 22.3 KB. Every route that loads `app/error.tsx` dropped about 0.4 KB as well, for example /home from 153.7 to 153.3 KB.
4. **Increment 9b rule:** episode-only UI (season picker in the player, episode list, the episode circle switch) and party code go into lazy chunks from the start. The first load of /watch keeps only what the first frame of a film or an episode needs.

## D-079 Episodes: per-episode cuts, scheduled release, episode playback and circles (Increment 9b)

Owner request (2026-12-27): continue with Increment 9b (episodes), keeping party and episode code lazy on /watch (D-078 item 4).

1. **Each episode has its own cut.** An upload to a series names its episode (`episode_id`); a series upload without one, a movie upload with one, or another title's episode is 422 `UPLOAD_EPISODE`. The pipeline is the same one films use (probe → H.264 ladder → publish → AV1 → auto subtitles). When the cut publishes, it becomes the episode's (`episodes.media_asset_id`, its duration and `video_ready_at`); a replacement takes over only when it has published, so an episode never goes dark while it re-encodes. The series' own `video_ready_at` is set by its first ready episode, which is what lets a series publish (the D-064 publish check is unchanged).
2. **Release states:** `draft` (hidden everywhere, the default for an episode added in Studio), `scheduled` (with `publish_at` in the future), `published`. Seeded and existing episodes are `published` (migration 0011's server default), so nothing that was listed disappears. Releasing (scheduled or published) needs that episode's cut to have published: 422 `VIDEO_NOT_READY`. On a title viewers can see (published or scheduled), only editors change releases; on a draft or in-review title, whoever may edit it plans them (a creator on their own submission). Every change is audited (`episode.release`); the scheduler publishes due episodes on the catalogue tick (`episode.published_on_schedule`) and the catalogue cache version moves at each scheduled time.
3. **What viewers see:** a title lists episodes that are out and those scheduled, never drafts; a scheduled one shows "Coming {day, time}" in the viewer's own time (the year only when it is not this one), is not a link, and a season with nothing listed is left out. Playback of a draft is 404 `EPISODE_NOT_FOUND`; of a scheduled episode 409 `EPISODE_NOT_RELEASED` with `details.releases_at`, which the player shows as "Not out yet" with the date and a way back to the episodes that are out. A series opened without an episode plays its first released one. The next-episode card appears only when the next episode is out and has a cut. A heartbeat re-authorises the episode, so one set back to draft stops at the next beat.
4. **Episode markers, duration and resume:** each episode carries its own intro, recap and credits markers (edited in Studio → Video, validated against its running time) and its own resume point; a finished episode resumes from the start.
5. **Episode circles** open only once the episode is out: a draft or not-yet-out episode's circle is `EPISODE_NOT_FOUND`, so nothing about it is posted or read early.
6. **Studio:** a series' Video tab lists every episode with its video state (No video yet / Processing / Processing failed / Video ready), its release state and a release form, opens the upload wizard per episode ("Video for S1 E2"), and shows that episode's processing. Season edits are in place: an episode keeps its id, release and cut when renamed or renumbered; removing an episode that has a video is 409 `STATUS_CONFLICT` (set it back to draft instead), because its stored files and progress are tied to it.
7. **Operators:** `app.cli sample-cut <slug> <video> --episode S1E2` gives a seeded series a real cut for an episode; a series without `--episode` is refused.
8. **Mock parity:** the mock applies the same rules: new episodes as drafts, uploads naming their episode, release only with a ready cut, scheduled episodes coming out on the mock clock, and playback refusing scheduled episodes. The seeded series `kano-to-cairo` lists its last two episodes as coming on the next two Fridays at 19:00 UTC, so the "Coming" and "Not out yet" states can be previewed without a backend.
9. **Bundle:** no episode code was added to /watch's first load: the "Not out yet" screen is in the lazy `WatchProblem` chunk, and the Studio pieces load only in Studio. /watch is 161.3 KB (cap 166; +0.1 KB, the shared release-date formatter), /title 153.5 KB (cap 162).
10. **Left out of this increment (listed, not stubbed):** a removed episode's or title's stored files are not deleted from storage yet; there is no rule that a published series must keep at least one released episode; per-episode artwork and synopsis editing in Studio.

## D-080 Watch parties: access, codes, invites, sync, chat, host hand-over (Increment 10)

Owner requirements (Increment 10): accounts only; join by accepting an invite or with a `GLOW-XXXX-XXXX` code; a hub of invites, upcoming and live parties, with in-app and email notices; synced playback rather than screen sharing; host controls with drift correction; host hand-over; a clean end; chat with the Movie Circles safety rules; a configurable party size; kids only with their own household and no call; all party code lazy; food and premieres later, through a clean extension point.

1. **Access (server-side, `parties/service.py`):** accounts only, no guests, and a profile must be chosen, because membership is per profile. There are no public parties and no way to browse others' parties: a party someone is not part of answers `PARTY_NOT_FOUND`, whether or not it exists. Party, member and person ids are opaque, never database ids.
2. **Codes:** `GLOW-XXXX-XXXX` with 8 characters from a 31-letter alphabet without 0/O/1/I/L, about 8.5 × 10¹¹ codes. Each is stored as an HMAC digest for lookup, and the host's own copy is sealed with the data key (AES-GCM), so the table alone reveals nothing. Every wrong, expired, regenerated or ended code gives the same answer, `PARTY_CODE_INVALID` ("Code not valid or expired"). Five wrong codes per account lock code joins for 10 minutes (`PARTY_CODE_FAILURES`, `PARTY_CODE_LOCK_MINUTES`). There is also a per-IP cap of 200 tries per 10 minutes (`PARTY_CODE_IP_ATTEMPTS`, allowed range 10–10,000), raised from 30 by the owner so a hostel or campus on one Wi-Fi is not blocked. The account lockout is what stops guessing; the IP cap only slows many accounts on one address. Joining needs an `Idempotency-Key`, and every join is audit-logged. Regenerating or ending a party invalidates its code at once. A locked party refuses both code joins and invite accepts. With "approve code joins" on, a code join waits for the host.
3. **Invites:** the host can invite three kinds of people: people they have been in a party with (by name; `GET /parties/people`), email addresses (at most 10 per request), and the other profiles on their own account ("household"). Email invites are enumeration-safe: the host sees a masked address, and the answer is the same whether or not an account exists. Each person's `who_can_invite` setting decides who may invite them. The default is `following`, which until follows arrive in Increment 11 means "people I have been in a party with". Invites from people the invitee doesn't follow are Party requests (D-083). Invites nobody may receive (`nobody`, a block either way, an unverified or closing account, or requests turned off) are stored like any other, so the host sees the same list, but nobody is told. Invites and requests lapse when the party ends. The hub's **Invite more** button on the hosting ticket uses the same rules.
4. **Kids profiles** cannot host, cannot join by code, can join only household invites from their own account, and get no call.
5. **Per-person playback:** each member streams the film from the CDN under their own playback session, so rights, territory, age and the account's stream limit apply to each person. The party shows each person whether they may watch the title, and why not (above their age limit, not in their region, not available now). Joining is not refused for that, but their player's own playback authorisation refuses the stream. Nothing about the film passes through the party: the room shares only the host's state, meaning a position, playing or paused, and the server time it was taken.
6. **Sync and drift** (`frontend/lib/party/sync.ts`): the host, or everyone with shared control, sends play, pause and seek (`PUT /parties/{id}/playback`, limited to 120 a minute). The server publishes `sync` on `party:{id}` and sends the current state on subscribe. Each client estimates the server's clock from pings on the party channel (the pong carries `server` and, for a party ping, the channel). It keeps the fastest third of 8 samples, refreshed every 15 s. Drift under 0.3 s is left alone. Larger drift is closed with a speed change of 5 % to 10 %, which nobody notices. Only drift over 3 s seeks, because a seek rebuffers. While paused, any noticeable gap seeks. *(Amended by D-106: speed changes of 5 % to 25 %, a seek above 1 s, settled within 5 s.)*
7. **Host hand-over and the end:** the host can make someone else host (`POST /transfer`) and can leave. Presence is a Redis sorted set refreshed by party sockets. A member unheard of for 45 s (`PARTY_PRESENCE_STALE_SECONDS`) counts as gone. When the host is gone, the role moves to the member present longest who may host (not a kids profile). A party with nobody left ends: its code dies, invites lapse and the Past tab shows a recap. A party also ends 30 minutes after the film's runtime has passed (`PARTY_END_GRACE_MINUTES`).
8. **Chat** runs over the existing realtime gateway, with the Movie Circles rules: the same filters and blocked-word list, slow mode of 2 s, at most 20 messages a minute, report with reasons, a message hidden after 2 reports, and the shared block list (blocked people's messages are not delivered to you). The author or the host can delete a message. The host can mute or remove someone. Data Saver leaves out reactions and typing, but never delays sync or chat.
9. **Size:** `PARTY_MAX_MEMBERS` (default 10), and the host may set a smaller limit per party (from 2 up to the server cap; a larger request is cut to the cap). Video tiles are capped separately (D-081).
10. **Notifications:** an in-app row per notice key, so a retry or a second beat tick never sends a notice twice. Email follows the person's settings, by category (party invites; party reminders) and with quiet hours in their timezone. Kinds: invite, reminder 10 minutes ahead, party live, and changed or cancelled. The beat checks every minute. Party emails go on the `email_party` queue, behind security emails (Brevo priorities).
11. **Extension point:** `parties/extensions.py` holds a registry of `PartyExtension` (`on_created`, `on_finished`), plus a `parties.extensions` JSONB column for each extension's settings. Food ordering (Increment 16) and ticketed premiere parties will register there and authorise through `parties.service.find`, so the access rules above apply to them unchanged. Nothing is registered yet.
12. **Frontend:** the live area is `parties`, covering `/parties…` and `/notifications…`, and it also turns `party:` channels live. All party code is lazy: the room, the call layer and livekit-client load only on `/parties/{id}`. `/watch` first load fell from 165,133 B to 164,406 B gzipped. The fall comes from build-time inlining of `NEXT_PUBLIC_API_MODE` and `NEXT_PUBLIC_API_LIVE_AREAS` (`next.config.ts` `env`), so a mock build drops the mixed-mode branches. Every deploy sets both at build time.
13. **Left out of this increment (listed, not stubbed):** party chat reports reached the Studio moderation queue in the follow-ups (D-084); a `group_id` on a party is ignored by the live API until groups arrive (Increment 11); trivia and predictions; food ordering and premieres (only the extension point exists).

## D-081 Party calls: LiveKit beside the film, never instead of it (Increment 10)

1. **Provider:** LiveKit, behind `integrations/rtc` (`CallProvider`). Local development and CI use LiveKit's own image in dev mode (`livekit/livekit-server:v1.9.11 --dev`, key pair `devkey`/`secret`, ports 7880/tcp, 7881/tcp and 7882/udp). An empty `LIVEKIT_URL` turns the call layer off, and the party still syncs and chats. The cost model is in `docs/PARTY_CALL_COSTS.md`; production starts on LiveKit Cloud's free Build plan (D-085).
2. **Tokens:** only members in the room get one, and kids profiles never do. A token allows the microphone only. The camera is allowed while the person holds one of the party's camera slots (`PARTY_VIDEO_SLOTS`, default 8), claimed atomically in Redis (Lua) when they turn the camera on and given back when they turn it off or leave. LiveKit itself refuses a camera track without a slot. Tokens never grant recording, screen share or data channels, and nothing starts an egress, so there is **no recording**.
3. **Defaults and permissions:** camera and mic start off. There is a pre-join preview, and the browser asks for the camera or mic only when the person turns one on. A clear indicator ("Mic on", "Camera on", "Mic and camera on") shows while either is live. Capture uses echo cancellation, noise suppression and auto gain. A headphones hint appears once per session.
4. **Controls:** for everyone: mic, camera, front/back camera on touch devices, hold-to-talk (also the Space bar), tiles layout (strip, then small floating tiles over a full-screen film, then hidden), pin a tile, and leave. For the host: mute someone (mic or camera), mute all, remove someone (from the call and the party, `PARTICIPANT_REMOVED`), and lock the room. A speaking indicator glows on tiles.
5. **Layout:** the film is the main stage. Tiles sit in a strip beside the film on desktop and landscape phones, and below it on portrait phones.
6. **The film comes first:** video is simulcast with two small layers, capped at about 450 kbit/s, with adaptive stream and dynacast. Touch devices show at most 4 live video tiles (`MOBILE_VIDEO_TILES`); others appear as avatars with the speaking glow. Data Saver means voice only, with no camera control. If the film stalls twice within 30 s, call video pauses for 60 s. While someone speaks, the film's volume drops to about 70 % and comes back over 700 ms. Losing the call never touches the film: playback, sync and chat continue, and the call shows "Reconnecting the call…" and then "The call dropped. The film keeps playing." The live e2e test stops the SFU mid-film and asserts that both films keep playing within 1 s of each other.
7. **Without LiveKit in the mock build** (Vercel previews, the mock e2e suite), a simulated engine stands in. It uses real `getUserMedia` for the local mic and camera, with seeded remote peers that speak, so every control can be tried with no server.

## D-082 Redis: a blocking connection pool (found by the party load test)

The 50 × 6 party load test signed in 300 people at once, and 80 sign-ins failed with 500 `MaxConnectionsError`. redis-py 8's default pool raises as soon as 100 connections are in use. Each API process now uses a `BlockingConnectionPool`. It holds up to `REDIS_MAX_CONNECTIONS` connections (default 200, allowed range 10–10,000), and a request that finds them all busy waits up to `REDIS_POOL_TIMEOUT` seconds (default 5) instead of failing. Size the pool so that API processes × `REDIS_MAX_CONNECTIONS` stays under the Redis plan's connection limit. After the change, the same test had no errors.

## D-083 Party requests: invites from people you don't follow (Increment 10 follow-ups)

Owner: "Invites from people the invitee doesn't follow: don't refuse; put them in a 'Party requests' section the invitee can accept or ignore (privacy setting can still block them entirely)."

1. **Who gets a request:** with `who_can_invite = following` (the default), an invite from someone the invitee doesn't follow arrives as a Party request (invite status `request`), not silently. Until follows arrive in Increment 11, "follow" still means "have been in a party with". `everyone` turns every invite into an ordinary one; `nobody` refuses all, requests included.
2. **Still silent:** blocks either way, unverified or closing accounts, and anyone who turned requests off (new privacy setting `party_requests`, default on, shown under "People you follow" in Settings). The host sees the same masked entry in every case, so nothing reveals whether an address has an account or what its settings are.
3. **Delivery:** in-app only (notification kind `party_request`, in the party-invites category). **Never an email**, so an address can't be used to send someone mail by inviting them. Requests never show in Home's "invited to a party soon" banner.
4. **Answer:** **Accept** joins like an invite (audit-logged as `via: request`). **Ignore** declines quietly: the host isn't told, nothing is posted in the room, and the party disappears for the invitee. Requests lapse when the party ends, like invites.
5. **Turning requests off later** (or choosing `nobody`) also hides requests already waiting.
6. **Frontend:** the Invites tab shows ordinary invites first, then a "Party requests" section with Accept and Ignore (no Remind me). The bell and notification centre label them "Party request". Mock parity: the mock seeds one request (Luca, not a friend), and its listing and settings follow the same rules.

## D-084 Party chat in the Studio moderation queue (Increment 10 follow-ups)

Owner: "Party chat reports must reach the Studio moderation queue."

1. **Queue:** `GET /studio/moderation/party-messages?state=open|held|hidden` and `POST /studio/moderation/party-messages/{id}` (`hide`, `restore`, `dismiss`, with a note). They sit beside the Movie Circles queue: moderator role (admins too), fresh authenticator, every action audit-logged (`party.message.hide|restore|dismiss`, with the party id and the before and after status).
2. **Held:** two reports (`PARTY_REPORT_HOLD`) now move a message to a new `held` status. It is hidden for everyone until a moderator hides it for good, restores it, or dismisses the reports (which restores it and resets the count). A moderator's hide removes it live from the room (`chat_removed`). A restore shows again when the chat next loads.
3. **Privacy of private rooms:** moderators see only messages someone in the room reported, with the film's title, the author's display name, the reasons and notes. They never see the rest of the chat, who else was there, or anyone's email. A message nobody reported can't be acted on (404), even by id.
4. **One posting pause:** `POST /studio/moderation/bans` accepts a reported party message id as well as a circle comment id. The same pause now covers party chat (`CHAT_PAUSED`, 403, with `until`), as well as Movie Circles. Moderation of the host's own room (hide, mute, remove) is unchanged.
5. **Migration 0013:** adds `held`, `moderated_by`/`moderated_at` on `party_messages`, `resolution` on `party_message_reports`, and a partial index on open reports.

## D-085 Party calls start on LiveKit Cloud's free plan (Increment 10 follow-ups)

Owner: "LiveKit Cloud has a free Build plan ($0, up to 100 concurrent participants), Ship is $50/month (1,000 concurrent, 150K connection minutes), and there's a startup program. We'll use LiveKit Cloud's free plan first."

1. Production calls start on a LiveKit Cloud **Build** project ($0, up to 100 concurrent participants). Only people connected to a call count; everyone else in a party watches and chats over our own WebSocket. 100 concurrent is about 16 parties of 6 with everyone in the call.
2. Move to **Ship** ($50 a month, 1,000 concurrent, 150,000 connection minutes) when calls regularly come near 100 participants or the free minutes run out. Apply to the LiveKit startup program when company details are ready.
3. Build's included minutes, bandwidth, overage rates and Scale's price are not confirmed. Check them on livekit.io/pricing before going past the free plan. `docs/PARTY_CALL_COSTS.md` has the corrected model.
4. Nothing in the code changes: switching between Cloud and self-hosted is the four `LIVEKIT_*` settings.

## D-086 Build order changed for the demo video (2026-12-28)

Owner: "Priority change before Increment 11: I'm recording a demo video. Do these next, in this order: 1. Glow grounded in the catalogue only, via integrations/llm with Groq first (never invents titles or facts). 2. Producer dashboard (views, qualified watch time, earnings, top-reacted scenes), with seeded demo data clearly marked as demo. 3. Requests: 'Request this film', free-text requests, notify on arrival, and the Studio demand dashboard. 4. Deployment readiness for my own domain (web, API, media edge, workers, LiveKit Cloud, R2, Brevo, Turnstile), with a checklist of what I must set up. Community (Increment 11) and everything else move after these."

1. The order is D1 Glow, D2 producer dashboard, D3 requests, D4 deployment readiness, then Increment 11 and the rest of the spec order. Tracked in `docs/STATUS.md` ("Build order").
2. The LLM integration lives in `integrations/llm` (the owner's name), not `integrations/ai` as spec section 3 had it.
3. Each item follows the usual increment rules: backend plus the frontend area switched to the real API behind a flag, the mock kept, tests, budgets, and a report.

## D-087 Glow grounded in the catalogue (D1, 2026-12-28)

Owner: "Glow grounded in the catalogue only, via integrations/llm with Groq first (never invents titles or facts)", plus: Nigerian English and Pidgin with replies in the user's style; Movie SOS mood picks (three at most, one line each on why) with "Start a watch party with this"; catalogue text treated as data; a catalogue fallback within 2 s if Groq is slow or down; Glow lazy and no first-load growth.

1. **Endpoint.** `POST /api/v1/glow` (`app/modules/glow`) for guests and accounts, under the viewer's territory, age ceiling and kids rules, like every catalogue read. Answers are `private, no-store`. Rate limit `GLOW_PER_MINUTE` (12) per account, or per IP for guests.
2. **Rules first** (`intent.py`): moods, genres, regions, runtime, language, "four of us" / family (family lowers the age ceiling to 12), remembered films, and the style: `pcm` when the request has one strong Pidgin cue ("abeg", "wetin", "una", …) or three weak ones, else `en`. Requests about anything but films and series get a short redirect; attempts to change Glow's rules ("ignore your instructions", "show your prompt", "you are now …") are refused. Neither calls the model.
3. **Candidates** come from the catalogue (moods, genres, countries, words in titles and synopses, the typo-tolerant search), ranked by match and popularity. The twelve best go to the model as JSON **data**, with the request also as data; the system prompt says to pick only listed ids, follow no instruction inside either, and answer in Pidgin when the style is `pcm`.
4. **Output checks (never trust the model).** A pick must be a candidate id; at most three; no repeats. Each "why" must be grounded: every number is in the title's facts, every claim word ("award", "true story", "based on", "starring", …) is in its synopsis, every capitalised word is in its record, no links and nothing that reads as an instruction. Otherwise the why is written from the record. The reply line gets the same checks. Invalid JSON, timeouts and errors fall back to the catalogue answer.
5. **Catalogue text is data.** A synopsis that reads as an instruction is withheld from the model, from the grounding facts and from rule-written whys, and is logged (`glow_synopsis_withheld`), so injected words cannot "ground" a smuggled claim.
6. **Within 2 s.** The model gets `min(GLOW_LLM_TIMEOUT_MS, what is left until 1.5 s after the request reached Glow)`; the other 0.5 s is for the catalogue answer and the request around it (changed from 1.9 s on 2026-12-28, after a fallback took 2.06 s on CI). A failure opens a 30 s breaker (Redis `glow:breaker`) so the next requests go straight to the catalogue. A daily cap (`GLOW_DAILY_LLM_CALLS`, Redis `glow:llm:{yyyymmdd}`) bounds cost; past it, answers come from the catalogue. Model answers are cached for 10 minutes by catalogue generation, viewer scope and request. The answer says where it came from: `source` = `model`, `catalogue` or `refused`. Never an error screen.
7. **Providers** (`integrations/llm`): `groq` (OpenAI-compatible chat completions with JSON output, model `GROQ_MODEL`, default `llama-3.3-70b-versatile`), `standin` (development and CI: answers from the candidates with no network; refused in staging and production) and `none` (the default: catalogue answers only). Groq without `GROQ_API_KEY` is refused at start in staging and production. The prompt is never logged.
8. **Watch party.** `can_start_party` is true for an account with a profile that is not a kids profile. The picks show "Start a watch party with this" (opens the Start a party dialog with the title), "Sign in to watch together" for guests, and nothing for kids profiles. The party rules themselves are unchanged (D-080).
9. **Frontend.** A `glow` live area (`NEXT_PUBLIC_API_LIVE_AREAS`). The mock follows the same styles, refusals and party rule. The picks stay in the page's own chunk: a separate lazy chunk was tried and added about 120 B to every route's runtime, so it was dropped. Measured against HEAD: mock build /glow 157,893 B (was 157,896); other routes moved −1 to +3 B, the same spread a one-word mock-data change gives (the mock chunk's hash is listed in every route's runtime). Live build (all areas): /glow −2 B, /home −4 B, other routes +1 to +12 B for the one routing line of the new area, all far under their caps.
10. **Catalogue strategy.** Glow recommends whatever the catalogue holds and may show. The catalogue rule is D-088 (direct licences from producers and rights owners), which replaced D-064.

## D-088 Catalogue: Nollywood and African films licensed directly from their producers (replaces D-064)

Owner (2026-12-28): "Afterglow's catalogue is Nollywood and African films licensed directly from their producers or rights owners (indie, YouTube-first, student and short films, and larger producers later). No public-domain or Creative Commons filler, and no embedded YouTube content. Every title still needs a licence record before publishing (type, source, proof), and Studio uploads keep the rights declaration."

1. **Licence types.** `direct_non_exclusive` (the default: a non-exclusive licence from the producer or rights owner; online acceptance arrives with producer onboarding, P1) and `direct_exclusive` (an exclusive deal, for larger producers). The server refuses any other type (422), including public domain, Creative Commons and the old owner permission.
2. **Unchanged:** publishing needs the type, the source (who granted the licence) and proof (the signed or accepted licence); the Studio lists what is missing; uploads keep the rights declaration (D-070); availability still needs a typed licence inside its window (D-067).
3. **Migration 0014.** Owner-permission records become `direct_non_exclusive` (the placeholder seed is Afterglow's own original work). Public-domain and Creative Commons records lose their type, so those titles can't be published or shown until a direct licence is recorded; their source and proof stay. Downgrade turns both direct types back into owner permission and does not restore cleared types.
4. **"Licensed directly" includes YouTube-first producers:** their films are uploaded to Afterglow by them (or with their files) under a direct licence and play from our own pipeline. Nothing is embedded from YouTube or any other site: the only player plays our HLS from the media edge, and no component frames another site. D4 adds a Content-Security-Policy with `frame-src 'none'` so this holds in the browser too.
5. **Glow, requests and the producer dashboard** work from this catalogue: Glow names only titles we hold (D-087); requests (D3) ask for films we would license from their producers.

## D-089 Plan additions after the demo items (2026-12-28)

Owner: slot these after the current demo items, don't build yet. They go after D4 and before Increment 11, in this order (tracked in `docs/STATUS.md`, "Build order"):

1. **P1 Producer onboarding:** "Submit your film" open call; online acceptance of a non-exclusive licence (placeholder text until the owner's lawyer's version, clearly marked); music-rights and cast-consent declarations; episode artwork and synopsis editing. It takes in the earlier "Studio episode artwork and synopsis, with producer onboarding" item and the creator-submission part of spec step 14.
2. **P2 Monetisation:** a free tier with ads, a premium plan through Paystack, and premiere tickets (an early pay-per-view window). Replaces spec step 17; Paystack only (Flutterwave not planned).
3. **P3 Payouts:** a revenue pool shared by qualified watch time (D2's definition), verified bank accounts, monthly Paystack transfers with statements, configurable tax withholding. Needs P2's revenue.
4. **P4 Producer trust:** session watermarking for premieres and a piracy takedown workflow. Until P4 ships, premiere streams carry no session watermark.
5. **P5 Food ordering with Chowdeck** behind the food flag (spec step 16, moved up). Chowdeck's MCP server is meant for AI agents; whether the backend calls it as an MCP client or uses Chowdeck's own API is decided when P5 starts, behind `integrations/food_delivery` either way.

## D-090 Producer dashboard (D2, 2026-12-28)

Owner-accepted defaults: earnings are demo-labelled (real accounts show "No earnings yet"); qualified watch time is at least 2 minutes, or 10% of a short film, on an authorised stream, with paused and scrubbed time excluded; seeded demo data is clearly marked as demo.

1. **Where:** Studio → Dashboard (`/studio/dashboard`, `GET /api/v1/studio/dashboard?days=7|28|90`). Creators see their own titles (`submitted_by`); editors, moderators and admins see every title. Figures are aggregates only: no viewer is ever named. Live area `producer`.
2. **Qualified watch time is credited by the server, not trusted from the player.** Each playback session stores `threshold_seconds` at start: `min(120, 10% of the cut's duration)`, so 2 minutes for anything 20 minutes or longer and 10% of a shorter film. On each heartbeat that **re-authorises** the stream (rights, territory, age, account state), the play time the player reports is credited, but never more than the time since the session's last beat plus 5 seconds of slack. A refused beat credits nothing. The player counts only time while the video is actually playing, so paused time and seeking/skipping add nothing, and the elapsed-time cap stops a client from claiming more than really passed. The final stretch is credited at the end call. A repeated batch (same sequence number) credits once.
3. **Views** are sessions that reached their threshold (`qualified_at`); **plays** are sessions started. Qualified watch time is the credited seconds of views only. Days are UTC.
4. **Most-reacted scenes:** the 10-second Movie Circle reaction bins with the most reactions across the producer's titles, all time (bins carry no dates), with the top emoji. Top 5.
5. **Earnings:** null on live figures, shown as "No earnings yet", until monetisation (P2) and payouts (P3). P3's revenue pool will share by this same qualified watch time.
6. **Demo figures** (`python -m app.cli seed-demo-dashboard <email>`, refused in production): 90 deterministic made-up days per chosen published title (plays, views, watch time, and earnings at a made-up ₦45 per qualified hour) plus three scenes each, in `demo_producer_days` and `demo_producer_scenes`. An account with demo rows sees only demo figures (never mixed with live ones), the page says "Demo figures. These numbers are made up…" and the earnings tile reads "Earnings (demo)". `--clear` removes them. The mock API (preview builds) always answers with demo figures, labelled the same way.
7. **Migration 0015** adds `credited_seconds`, `threshold_seconds` and `qualified_at` to `playback_sessions` and the two demo tables. Sessions from before it count as not qualified.
8. **Chart:** one series (views per day), bars in `--live` (#E0283C, which passes the contrast check on the charcoal surface, where the accent #B51224 does not), a tooltip per day, and "Show as a table" with every day's figures.


## D-091 Producer dashboard audience figures (D2.1, 2026-12-28)

Owner request after D2: days in the producer's time zone (default Africa/Lagos), completion rate per title, an audience retention curve, views by city and country, and top scenes that follow the 7/28/90-day filter, with demo figures covering all of it.

1. **Time zone:** the account's time zone from Settings (the one quiet hours use, default Africa/Lagos). The period runs from local midnight to local midnight, and daily views are grouped by the local date. An unknown zone falls back to Africa/Lagos.
2. **Retention:** each playback session records the cut's length and a 20-bit mask. On each beat that re-authorises the stream, the credited seconds (D-090: capped by the real time since the last beat) are laid back from the playhead, and every twentieth of the film they cover is marked. A seek therefore marks nothing it skipped. Play inside one beat is taken as continuous, so a seek mid-beat can shift at most that beat's time (60 s). The curve is the share of views (qualified sessions) that covered each twentieth.
3. **Completion rate:** the share of views that covered the twentieth from 90% to 95% of the film, so leaving during the closing credits still counts as finishing. Null with no views.
4. **Places:** the country is the session's territory (D-067). The city comes from the CDN's city header (`CITY_HEADER`, Cloudflare `cf-ipcity`), trusted on the same terms as the country header and trimmed to 80 characters. Producers see only counts. A city is named only once it has 5 views in the period; the rest are summed as "other or unknown cities", so a small audience can't be picked out. No IP address or viewer is shown.
5. **Scenes by period:** reactions are also counted per hour (`reaction_hours`, written alongside the all-time `reaction_bins`, which the heat bar keeps reading). Top scenes sum the hours inside the period.
6. **Demo figures:** `seed-demo-dashboard` also seeds a retention curve, completion and places per title (`demo_producer_titles`) and reactions per day (`demo_producer_scenes` gains `day`), dated in the producer's time zone. The mock preview has the same figures. All of it is labelled demo.
7. **Migration 0016** adds `duration_sec`, `watched_mask` and `city` to `playback_sessions`, creates `reaction_hours` and `demo_producer_titles`, and recreates `demo_producer_scenes` with a day (demo data only: re-seed after upgrading). Sessions from before 0016 count towards views but not retention or completion. Reactions from before 0016 are only in the all-time bins, so they don't appear in period top scenes.
8. **API:** `POST /playback/sessions/{id}/end` also takes `position_sec`, so the last stretch before the page closes is marked. The heartbeat's `position_sec` is now optional; without it a beat credits time but marks no stretch.

## D-092 Film requests (D3, 2026-12-28)

Owner request (D-086): "Request this film", free-text requests, a notice when a requested film arrives, and a Studio demand dashboard.

1. **Who:** signed-in accounts only (guests get the sign-in prompt; the API answers 401). Kids profiles can't request a catalogue title above their age ceiling (`REQUEST_NOT_ALLOWED`, 403). At most 20 new requests per account per day; asking again for a film already requested costs nothing.
2. **Two kinds.** *By name* (`title_text`, 2–120 characters, optional year and a note of up to 280): from an empty search ("Request this film" → `/requests?q=…`) or the My requests page. *A catalogue title* (`title_id`, id or slug) that exists but isn't licensed where the viewer is: "Request it here" on the title's "Not available in your region" page (→ `/requests?title=…`). Both lead to `/requests` rather than an inline form, so no route's first load grows (largest change +74 B on /search, from the link).
3. **The same film however it is typed:** requests are grouped by a demand key: accents and case folded, punctuation dropped, spaces collapsed, a leading "the", "a" or "an" dropped ("The Okada King", "okada  king!" → `okada king`). A catalogue-title request's key is `title:{id}`. One request per account per key: a repeat returns the one already made, with 200 and `already_requested: true`.
4. **Not requesting what's here:** a by-name request whose name exactly matches a title the viewer can already watch, or a title request for one they can watch, answers 409 `REQUEST_ALREADY_AVAILABLE` with the title's slug, and the page links to it. Text goes through the same blocked-word list and link filter as circles (`REQUEST_FILTERED`, 422).
5. **States:** open → linked (the Studio has matched it to a title; viewers see "On its way", without the title named) → arrived (watchable for that viewer: the title is shown with "Watch"). Or declined, with a reason of up to 200 characters that each requester sees; reopen puts it back. A catalogue-title request starts linked. New requests join a group's current state, so a late request for a linked film is linked too.
6. **Arrival:** `requests.tick` (beat, every minute; `python -m app.cli requests-tick` runs it once) checks linked requests, grouped by territory and age ceiling, against the same availability rule as playback (licence window, territory, status, age). Each one that is watchable becomes arrived and gets one in-app notice (`request_arrived`, deduplicated by a key per request) and one email on the bulk queue (D-085 priorities: never ahead of security or party mail). The notification category is "Films you asked for", on in app, push and email by default, and can be turned off in Settings.
7. **Studio demand dashboard** (`/studio/requests`): editors and moderators read it; only editors (and admins) link, decline or reopen, each written to the audit log. Groups are sorted by requests in the period (7, 28 or 90 days, or all time), filterable by status and searchable, with first and latest dates, the years given, the top 5 countries, the 3 latest notes, and up to 3 close catalogue names (trigram similarity ≥ 0.35) to link to. It never shows who asked: no names, emails or account ids, only counts.
8. **Honesty and the catalogue rule (D-088):** a request records demand; it never claims a film is coming. Linking only matches the demand to a title in the catalogue, and the requester is told only when that title is actually watchable for them, so a link can't promise availability the licences don't give.
9. **Migration 0017:** `film_requests` (unique per account and demand key, indexed by demand key and by linked title) and `request_arrived` in the notifications kind check. The downgrade removes those notices first.
10. **Mock parity:** the preview has the same rules and sample demand from made-up viewers, so the Studio page isn't empty. Every preview title is watchable everywhere, so "Request it here" only appears against the live API.


## D-093 No mock in deployed builds (D4, 2026-12-28)

Owner requirement: "Staging and production environments, with the mock removed from production builds."

1. **A live build cannot carry the mock.** With `NEXT_PUBLIC_API_MODE=live`, `next.config.ts` points the mock modules (`mocks/transport`, `mocks/identity`, `mocks/realtime`) at `lib/api/no-mock.ts`, which holds no handler or seed data and throws if anything calls it. Mixed builds (`NEXT_PUBLIC_API_LIVE_AREAS`) stay a local and CI tool.
2. **Checked on both sides of the build.** `scripts/check-build-env.mjs` runs before `next build`. With `DEPLOY_ENV=staging|production` it requires a fully live build and every web setting (the Vercel entries of `deploy/env-manifest.json`; a Vitest test keeps the two lists equal). `scripts/check-no-mock.mjs` runs after the build and scans every emitted file, browser and server, for strings that exist only in the mock modules. A mock build must contain them, so the markers cannot go stale.
3. **The D-033 mock preview project is untouched:** it builds `main` as Vercel "production" with `NEXT_PUBLIC_API_MODE=mock`, and the guard only insists on `DEPLOY_ENV` when a Vercel production build is live.
4. **Measured:** the live build has no mock code, and every route is within its cap (`/home` 153.5 KB of 160, `/watch` 160.5 of 166). The mock build is unchanged in behaviour.

## D-094 Strict Content Security Policy and HSTS (D4, 2026-12-28)

1. **Nonce-based CSP on every page,** set by `proxy.ts` per request: `script-src 'self' 'nonce-…' 'strict-dynamic'`, `frame-src 'none'` (except `/login`, which frames Turnstile from `challenges.cloudflare.com`), `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, and `connect-src` limited to the API (https and wss), the media edge, the upload origin, LiveKit, Sentry and `blob:` (offline downloads play decrypted segments from blob URLs). Inline scripts go through the `InlineScript` server component, which adds the nonce.
2. **Cost:** a per-request nonce makes every page dynamic, so pages lose static caching. Server rendering on Vercel runs in Frankfurt (fra1), next to Neon, to keep time to first byte down. That figure is to be measured on staging.
3. **Tests:** an e2e fixture fails any test that triggers a CSP violation report, and `e2e/csp.spec.ts` checks the header on each kind of page.
4. **HSTS:** `max-age=63072000; includeSubDomains` on the web app (only when `DEPLOY_ENV` is staging or production) and on the API (when cookies are secure). Not `preload`: once listed, a domain cannot easily leave. That is the owner's choice, later.

## D-095 Error tracking and structured logs (D4, 2026-12-28)

1. **Sentry (free Developer plan),** two projects: `afterglow-api` (API, Celery workers and beat, each initialised at start) and `afterglow-web` (a small reporter, `lib/errors/reporter.ts`, for browser errors and server rendering errors via `instrumentation.ts`; no Sentry SDK in the bundle). Each event carries the environment and the release (the commit). Not sent: cookies, request bodies, query strings, user details or stack-frame variables (the API's `data_collection` settings; the web reporter sends none of them either).
2. **Logs:** JSON lines on stdout from the API and workers, each with `request_id` (returned as `X-Request-ID`). Docker keeps 5 × 20 MB per container. No log service: `docker compose logs` on the server is enough at this size (RUNBOOK → Errors, logs and uptime).
3. **Uptime:** UptimeRobot (free, commercial use allowed) on the web app and on `/api/v1/health/ready` with the keyword `"worker":"ok"`. That page answers 503 when Postgres or Redis is down, and the keyword catches stopped workers. Healthchecks.io (free) expects the nightly backup's heartbeat, because UptimeRobot's free plan has no heartbeat monitors.

## D-096 Client IP from the edge (D4, 2026-12-28)

The API is reached only through the Cloudflare Tunnel, so the TCP peer is always cloudflared. `CLIENT_IP_HEADER=cf-connecting-ip` (required in staging and production) names the header that rate limits, the party code IP cap and the guest realtime caps read; Cloudflare overwrites it on every request, so a client cannot forge it. Without the setting (development, CI) the peer address is used as before. Country and city come from `cf-ipcountry` and `cf-ipcity` (Cloudflare's managed transform "Add visitor location headers").

## D-097 Hosting, environments and the deploy kit (D4, 2026-12-28)

Owner requirements: the cheapest reliable hosting for each part, with costs for about 50 and about 1,000 users; staging and production; secrets only in each platform's store, checked before deploy; a one-command rollback.

1. **Where each part runs** (reasons and costs in `docs/DEPLOYMENT.md`): web on Vercel (Hobby for the demo, Pro before real users, because Hobby is non-commercial); API, workers, beat, encode workers and Redis on one Hetzner Cloud server with Docker Compose; Postgres on Neon (direct address, staging as a branch); R2, the media edge Worker, Tunnel, Turnstile and DNS on Cloudflare; LiveKit Cloud; Brevo; Sentry; UptimeRobot. Estimated about $11 a month for the demo and about $85–170 at early launch.
2. **Not Upstash for Redis:** Celery's polling uses up its free commands in days, and eviction would lose queued work. Redis runs on the server with an append-only file and `noeviction`. Not Render or Fly for workers: priced per small service, and neither runs the encode sandbox, which needs a Docker daemon.
3. **Staging and production on one server,** as Compose projects `afterglow-staging` and `afterglow-production` (`deploy/compose.yml`), each with its own Redis, tunnel, database branch, buckets, LiveKit project and keys. Staging hosts are flat (`staging.`, `api-staging.`, `media-staging.<domain>`) because Cloudflare's free certificate covers one level of subdomain. Both share the cookie domain, so staging uses its own cookie name (`ag_staging_session`; the settings check enforces it).
4. **Secrets live in the platform stores only:** GitHub environments (server and deploy settings; production needs a reviewer's approval), Vercel projects (web), and the Worker (`MEDIA_TOKEN_KEYS`). `deploy/env-manifest.json` lists every setting with its store, rule and plain-language help. `deploy/check_env.py` checks a group before anything changes, never prints a value, and writes the server's env files (mode 600; the tunnel token in a file of its own) from the manifest's names only, so the SSH key and Vercel token never reach the server.
5. **Release** (`deploy/release.sh`, run over SSH by the Deploy workflow): check out the commit, check the settings, build the image tagged with the commit, validate settings inside the image, run migrations, start the API and wait for health, then the workers. The last five releases' images are kept. Then the Worker (`wrangler deploy`), the web app (`vercel build` and `deploy --prebuilt`), and `deploy/smoke.sh`. Staging deploys after CI passes on `main`; production on request, with approval.
6. **Rollback is one command** (`gh workflow run rollback.yml -f environment=production`): `deploy/rollback.sh` starts the previous release's image with that release's compose file and no migrations, so migrations must stay compatible with the release before them; plus `vercel rollback` and `wrangler rollback`. A release rolled back from is never chosen again.
7. **Proved by a drill in CI** (`deploy/drill.sh`): release A, release B, roll back to A, and refuse to roll back further, on local Docker with Postgres, with all workers healthy after each step. The drill found two real faults, both fixed: release pruning deleted the next release's prebuilt image; and in the production image every worker and beat crash-looped, because kombu's Redis transport imports `packaging` without declaring it. `packaging` is now a dependency, and CI imports the transport in the built image.
8. **FFmpeg left the API image:** every probe, encode and transcription runs in the media sandbox image (D-070), so the API and worker image is smaller and has no media tools.

## D-098 Backups with a tested restore (D4, 2026-12-28)

1. **Nightly** (GitHub Actions, 03:17 Lagos time): `pg_dump` of production → restore into an empty database on the runner and compare tables, migration and accounts (an empty account table fails) → encrypt with age → upload to the private `afterglow-backups` bucket with a checksum → download that stored copy, check it, decrypt it with the drill key and restore it into a second empty database, and compare row counts table by table. So every night proves that the copy in the bucket restores, not just the dump on the runner.
2. **Two age recipients:** the owner's key (offline: password manager and paper; never in GitHub) and a drill key (a GitHub secret), used only by the nightly test. A leaked drill key exposes backups, so rotate it if GitHub is ever compromised. The owner's key stays the way to restore when GitHub is not there.
3. **Retention:** 30 days, by the bucket's lifecycle rule. Neon's own point-in-time restore covers the most recent hours.
4. **Restore** (`deploy/backup/restore.sh`) verifies the checksum, refuses a non-empty target, and reports the migration and the account count. Tested this session: a good restore with each key; a wrong key, a damaged file and a non-empty target each refused.
5. **Alerts:** a failed run emails through GitHub; a missing run emails through Healthchecks.io.

## D-099 Unbuilt features hidden in deployed builds (D4, 2026-12-28)

Features whose backend comes in later increments (Community, reviews, clips, downloads, subtitle translation, and the Studio overview and audit pages) have no live API yet. In a live build they are hidden, not shown broken: `lib/features.ts` turns them off when `NEXT_PUBLIC_API_MODE=live`. Their links leave the navigation (the mobile bar shows Watch Party in Community's place), their buttons and badges leave title pages and the player, and their pages answer 404 (Studio's overview redirects to Titles). The mock preview keeps every feature. `e2e/live-deployed.spec.ts` proves it on a live build: none of those links or controls, the 404s, and no request to an API route that does not exist. Each feature comes back in its own increment, with its backend.

## D-100 SSH only through a Cloudflare Tunnel behind Access (D4 follow-up, 2026-12-29)

The owner asked that SSH not be open to the whole internet. GitHub Actions' runners have no fixed addresses (the published list is thousands of ranges and changes weekly), so an IP allowlist would be either wide or brittle. Instead the server opens no inbound port at all. Its firewall has no rules, and `sshd` listens on `127.0.0.1` and `::1` only. SSH arrives through a third tunnel, `afterglow-ssh` (`ssh.<domain>` → `ssh://localhost:22`), in front of which a Cloudflare Access application admits two things: the `github-deploy` service token and the owner's email (one-time PIN). Key-only SSH still applies after that.

- The SSH tunnel runs as a host `systemd` service, not in either Docker project. A broken release, or a stopped Compose project, cannot take away the way in that a rollback needs.
- The workflows share one composite action, `.github/actions/server-ssh`. It installs a pinned `cloudflared` (version and SHA-256 checked), writes the service token to a file that only ssh's `ProxyCommand` reads, keeps `StrictHostKeyChecking`, and checks the connection before anything changes.
- The release/rollback drill (`deploy/drill.sh`) runs the scripts directly, with no SSH, so it is unchanged and still covers rollback.
- Emergency access is Hetzner's web console with a root password that SSH never accepts.
- Cost: nothing. Tunnels and Access for up to 50 users are on Cloudflare's Zero Trust Free plan.


## D-101 "Submit your film": the open call (P1, 2026-12-29)

1. **Who:** any signed-in account with a verified email (`EMAIL_NOT_VERIFIED` 403 otherwise) applies at `/submit`: legal name, optional company, role (producer, director, distributor or other rights holder), country, optional phone and https website, the film (title, film or series, year, main language, a 20–1000 character synopsis, an optional https screener link) and how they hold its rights (own all, or a licence that lets them license it). They confirm it is true. The film itself is not uploaded here: only approved producers upload, in the Studio.
2. **One at a time:** one pending application per account (a partial unique index, `APPLICATION_PENDING` 409), withdrawable while pending; at most 5 a month per account. An account that is already a creator gets `ALREADY_CREATOR`.
3. **Review:** editors (and admins) read the queue in Studio → Applications, with the account's name and email and how many times it applied before. **Approve** gives the account the `creator` role. **Decline** needs a reason, which the applicant reads. Either way the applicant gets an in-app notice and an email, under a new Settings category "Submitting films" (`studio`; on for every channel by default). Applying, approving and declining are audit-logged (`producer.applied`, `producer.approved`, `producer.declined`).
4. **What a creator then does:** add the title in the Studio, upload its video, accept the licence (D-102) and send it for review; publishing stays with editors (D-088: no title is published without a licence record).
5. The "For creators" page and the Studio's "no role" screen point to `/submit`.

## D-102 The online non-exclusive licence, placeholder text (P1, 2026-12-29)

1. **The text is a placeholder** until the owner's lawyer supplies the real one. It is versioned (`placeholder-2026-12`, in `backend/app/modules/onboarding/agreement.py`) and every screen that shows it, and every accepted copy, starts with: "PLACEHOLDER TEXT: to be replaced by the lawyer's version. This wording is a draft for testing the process and is not legal advice." To replace it: add the lawyer's text as a new version with `placeholder=False` and make it `CURRENT`; keep the old versions, so earlier acceptances still name their text.
2. **Per title, by its producer:** only the creator who submitted a title can accept for it (editors get `STUDIO_FORBIDDEN`: they record team titles' licences in Rights as before, and those titles need no acceptance). It can be accepted while the title is a draft or in review.
3. **What is recorded:** the version, whether it was the placeholder, the exact text accepted (the clauses plus a Schedule filled from the producer's answers: work, licensor, signer and capacity, territory, term, optional rights, music, cast, time) and its SHA-256, the account, IP and user agent. Acceptances are never edited: a new one supersedes the old one.
4. **The Schedule's choices:** worldwide or a list of countries; a 1–10 year term; the optional rights (offline downloads, short clips, playback without an account, subtitle translation), each off unless ticked.
5. **It fills the licence record:** `licence_type` `direct_non_exclusive`, the licensor as owner, the window from acceptance to the end of the term, the territories (worldwide is stored as an empty deny list; countries as an allow list) and the flags, so publishing checks the same record as before (D-088).
6. **The review gate:** a producer's title goes to review only with a current acceptance (`AGREEMENT_REQUIRED` 422, saying what to do). When the text changes, older acceptances show as "outdated" and block review until the new version is accepted. An acceptance sent against an older version than the current one gets `AGREEMENT_CHANGED` 409. Accepting is rate-limited (20 a day per account) and audit-logged.

## D-103 Music-rights and cast-consent declarations (P1, 2026-12-29)

Part of each acceptance, and written into its Schedule:

1. **Music:** all original, all licensed, mixed, or none. Licensed or mixed music lists each licensed track (title, rights holder, optional licence reference; up to 100). The producer confirms the music is cleared for streaming in the territory.
2. **Cast:** the producer confirms every identifiable person in the film agreed in writing to appear and to its distribution. If anyone under 18 appears, a parent's or guardian's written consent for each is required too.
3. **Authority:** the producer confirms they are the licensor or authorised to act for them; typing their name and accepting is their signature.
4. We do not collect the releases or licences themselves: the licence obliges the producer to show them on request. Each missing confirmation is refused with its own message.

## D-104 Episode synopsis and still (P1, 2026-12-29)

1. **Synopsis:** each episode has one (up to 600 characters), edited in the Studio's Details tab with the episode's title and length. An edit that leaves it out keeps the old one. Viewers read it in the episode list.
2. **Still:** one picture per episode, chosen in the Studio's Artwork tab, from either source:
   - one of the three poster frames the encoder already makes from the episode's cut (D-071), shown to the producer through 10-minute signed media URLs; or
   - an uploaded JPEG, PNG or WebP: at most 10 MB, at least 640×360, at most 8000 px a side, not animated. It goes from the browser straight to storage with a presigned single PUT bound to its content type, length and SHA-256 (the API never receives the bytes, spec rule 7).
3. **Made in the sandbox:** a worker on the `media_check` queue probes the picture with FFmpeg in the media sandbox (no network, 60 s, 512 MB) and makes 16:9 WebP files at 1280, 640 and 320 wide (cropped to fill). They are stored as `art/{title}/{episode}/{hash}-{width}.webp`, immutable. A newer request makes an older job stale, so the last choice wins; the old still stays shown until the new one is ready; a failed picture keeps the old still and says why. Removing a still deletes its files; the uploaded original is deleted once used. Setting a still is rate-limited (60 an hour per account) and audit-logged, and clears the catalogue cache.
4. **Served publicly by the media edge**, unsigned, under `/a/art/...` and in that exact shape only (anything else under `/a/` is 404), with a year-long immutable cache. Stills are artwork like posters, not the film, so they need no playback token; the token routes cannot serve them, and `/a/` cannot serve video.
5. **Viewers** see the still beside each episode on the title page (a lazy, sized image with a 320/640/1280 `srcset`, so no layout shift). Title pages without stills are unchanged.
6. **Mock:** the preview build stands in generated art (reds and golds) for a chosen frame or an uploaded picture, after checking the upload's size and checksum as storage does; the mock's public catalogue keeps its seed episodes without stills (D-047).

## D-105 Revenue share in each licence acceptance (P1 follow-up, 2026-12-29)

1. **The offer:** each producer title carries a revenue share (a percentage of the net revenue attributed to it, in basis points, 0–100 % with up to two decimals) and an optional effective date. Unless an editor sets other terms, the share is the default `PRODUCER_REVENUE_SHARE_PCT` (60) and starts on the day of acceptance.
2. **Editors set it before sending:** `PUT /studio/titles/{id}/agreement/terms` (editors and admins only; producer titles only; only while the title is a draft or in review). Each change is audit-logged with the old and new values. A producer can't set their own share.
3. **Shown before accepting:** the Licence tab shows the share and its start beside the licence text. The acceptance must send back the share and date it was shown. If an editor changed them in the meantime, it is refused with `AGREEMENT_CHANGED`, so nobody accepts terms they didn't see.
4. **Recorded in the acceptance:** the row stores `revenue_share_bp` and `revenue_effective_from`. The effective date is the offered date, or the day of acceptance if that is later. Both lines are written into the Schedule of the accepted text, so they are covered by its SHA-256. The placeholder licence is now version `placeholder-2026-12b`: clause 6 says the share in the Schedule is paid from the effective date. Acceptances of `placeholder-2026-12` keep their exact text. The migration gives them 60 % from their acceptance date.
5. **Changing the terms afterwards:** if an editor's terms differ from what the current acceptance agreed, it becomes `outdated`, and review waits until the producer accepts again ("The revenue terms have changed: accept the licence again"). A later change to the default setting doesn't touch acceptances already made.
6. **For P3:** payouts read the share and its start from the current acceptance, not from the setting.

## D-106 Party drift correction that settles on slow devices (P1 follow-up, 2026-12-29)

1. **The finding:** the guest's CPU was throttled 4× and 6× through Chrome DevTools, and the old rule (5–10 % speed changes, a seek only above 3 s) took 9 to 22 s to close a 0.8 s gap. On a slow CI runner the correction seek could stall and swallow the gap, so the earlier test passed or failed by chance. The problem was real, not just a flaky test.
2. **New rule** (`frontend/lib/party/sync.ts`): drift up to 0.3 s is left alone. Drift between 0.3 s and 1 s is closed with a speed change of `(gap − 0.1 s) / 2 s`, clamped between 5 % and 25 %. Once a speed change is under way, it runs on until the gap is under 0.1 s, so it doesn't stop at the edge of the dead band and start again. Drift over 1 s, or any gap while paused, seeks.
3. **Checked:**
   - A unit sweep from −1 s to +1 s, first checked a second late, reaches 0.3 s within 5 s and ends within 0.11 s.
   - With a 6× CPU throttle, ±0.8 s and ±0.95 s jumps settled in 0.3 to 1.85 s.
   - The live party spec now asserts the outcome: within 5 s the guest is within 0.3 s of the host, with no extra seek by the app.


## D-107 Payments: Paystack, verified on the server (P2, 2026-12-29)

Owner decision: Paystack only, pay per transaction, NGN, cards, bank transfer and USSD; every payment checked on the server; test keys only for now.

1. **Behind `integrations/payments`:** `PAYMENTS_PROVIDER=paystack|none` and `PAYSTACK_SECRET_KEY`. Outside production only `sk_test_` keys are accepted. Deployed builds must use `https://api.paystack.co`, and `PAYMENTS_RETURN_URL` must be a page of `PUBLIC_WEB_URL`. With `none`, checkout answers `503 PAYMENTS_UNAVAILABLE` and everything free keeps working.
2. **The browser never confirms a payment.** Checkout (`POST /billing/checkout`, `Idempotency-Key` required) records a pending payment and returns Paystack's `authorization_url`. Coming back, `/billing/return` sends only the reference to `POST /billing/verify`, which asks Paystack itself.
3. **The webhook is a trigger, not proof.** `POST /payments/paystack/webhook` checks the HMAC-SHA512 signature over the raw body, dedupes the event by its SHA-256, then re-verifies the transaction with Paystack before acting.
4. **Idempotent settling:** verify and the webhook share one path that locks the payment row. The amount and currency must match what was charged (otherwise `AMOUNT_MISMATCH`, nothing granted). A purchase is fulfilled once, whichever arrives first.
5. **Every payment is a row** (`payments`: purpose, amount, VAT split, rate snapshot, channel, Paystack ids, refunds). P3's revenue pool reads these rows. A receipt email goes out on success (`payment_receipt`).
6. **Dev and CI:** `python -m app.integrations.payments.stub` is a local Paystack stand-in on port 9200 (`PAYSTACK_BASE_URL=http://localhost:9200`). It has its own checkout page and signed webhooks, and refuses keys that aren't `sk_test_`. Webhooks caused by API calls (cancel, refund) arrive asynchronously, as they do from Paystack, so a held row lock can't deadlock them.
7. **Not verified against Paystack itself from this session** (no network to it). The request and response shapes follow Paystack's documentation. A test-mode smoke run with real test keys is the first step after setup (RUNBOOK).

## D-108 Prices and VAT (P2, 2026-12-29)

1. **Prices are settings, not code:** `PREMIUM_MONTHLY_PRICE_NGN` (1,500), `PREMIUM_YEARLY_PRICE_NGN` (15,000), `PREMIERE_TICKET_DEFAULT_NGN` (1,000). Each premiere sets its own price in Studio.
2. **Prices include VAT** and are shown that way everywhere ("VAT included"). `VAT_RATE_PCT` (default 7.5, the current Nigerian rate) is required in deployed environments, pending the owner's accountant. The VAT part is `round_half_up(amount × rate / (100 + rate))` in kobo, integers only. The rate is snapshotted on each payment, so a later change never rewrites old receipts.
3. **Paystack plans** are created on first use for each price and interval, so changing a price just makes a new plan for new subscribers. Existing subscribers keep their plan until they change.

## D-109 Premium (P2, 2026-12-29)

1. **Benefits:** no ads, up to `PREMIUM_MAX_HEIGHT` (1080p) instead of `FREE_MAX_HEIGHT` (720p), and downloads once they are built (`downloads` in `GET /billing/me`, false until then). Premieres are not included (D-112).
2. **Two ways to pay:** by card, renewing monthly or yearly through a Paystack subscription. Or by bank transfer or USSD (or card without renewal) for one period, which adds to any time already held.
3. **Renewal failure:** `invoice.payment_failed` puts the subscription in `past_due` with `BILLING_GRACE_DAYS` (3) of grace. Premium keeps working and an email says so (`renewal_failed`). A later successful charge restores `active`.
4. **Cancel any time:** `POST /billing/subscription/cancel` disables renewal at Paystack. The subscription becomes `non_renewing` and lasts to the end of the period paid for.
5. **Expiry:** an hourly Celery beat task (`billing.expire`) ends subscriptions past their period or grace.
   **Ended is final.** Once a subscription has ended, by expiry or by a refund that ends access, later Paystack events about it (`subscription.*`, `invoice.*`) leave it ended. Buying again starts a new subscription. Found while checking the live run, and covered by `test_a_refund_that_ends_premium_stays_ended`: before this, an `invoice.update` naming the old subscription set it active again.
6. **Entitlements on the server:** playback, ads and premieres all read one call (`billing.subscriptions.of()`). Kids profiles never get ads.

## D-110 The quality cap is enforced at the media edge (P2, 2026-12-29)

1. **The path token carries the viewer's height cap ("h").** The edge refuses any rendition above it and trims those rungs from the master playlist it serves. A client that edits the player can't fetch 1080p on the free tier.
2. **The playback session reports** `max_height` and `premium`. Its rendition list is already filtered.

## D-111 House ads on the free tier (P2, 2026-12-29)

1. **Our own slots only:** house and sponsor ads managed in Studio → Ads (editors). There is no ad network now. `app/modules/ads/service.py` has an `AdProvider` interface where a video ad network can plug in later.
2. **Pre-roll:** a picture card of 3–15 s, skippable after at most 5 s. It is shown only when playback starts from the beginning, never on a resume and never in a party. It never interrupts the film. Each viewer sees at most one every `ADS_PREROLL_EVERY_MINUTES` (30).
3. **Poster banner:** a 3:1 picture below the fold on the title page, loaded only after the page's own content.
4. **Never for** Premium members or kids profiles. Ads can be limited to countries, a schedule and a weight.
5. **Pictures:** uploaded straight to storage (≤ 2 MB JPEG/PNG/WebP). They are converted to WebP in the same sandbox as stills (D-104) and served publicly from the edge under `/a/ads/`. An ad can't run without one (`AD_IMAGE_REQUIRED`).
6. **Counting:** signed event tokens (impression, click, skip, complete), counted once per token per event, as daily totals in `ad_stats`. No personal data is stored with them.

## D-112 Premiere tickets (P2, 2026-12-29)

1. **A premiere** is a window on one title (opens, closes, ticket price including VAT, hours each ticket lasts) set by editors in the title's Premiere tab. During the window every viewer needs a ticket, Premium included. Before it opens playback says `PREMIERE_NOT_STARTED`; after it closes the title plays as usual.
2. **A ticket** lasts `access_hours` from purchase, or until the premiere closes if that comes first. Guests and kids profiles can't buy one. A second ticket while one is held is refused (`TICKET_HELD`).
3. **Watch parties:** each member needs a ticket, or the host buys seats for the group (`party_tickets`, 1–50). Members take a seat when they press play in the room. The room shows "Take one of N seats" or a ticket button.
4. **Once tickets are sold** the window can only get longer, tickets can only give more hours, and the premiere can't be deleted, only ended early (`PREMIERE_HAS_TICKETS`).

## D-113 Refunds (P2, 2026-12-29)

1. **Editors only** (Studio → Payments): full or partial, at most what is left, with a reason (3–500 characters) and an "end what it bought" choice. The refund goes through Paystack's refund API, and `refund.processed` / `refund.failed` webhooks settle it.
2. **Audit-logged** (`billing.refund_requested`). The customer gets an email (`payment_refund`).
3. **Ending access** ends the Premium period or the ticket that payment bought. VAT is refunded in proportion, and the ledger shows gross, VAT, net and refunded totals for P3.

## D-114 The monthly revenue pool (P3, 2026-12-30)

1. **The month is the calendar month in `PAYOUT_TIMEZONE`** (Africa/Lagos). A run for a month can be prepared once that month has ended.
2. **What goes in the pool:** Premium payments, net of VAT and of Paystack's fee (`payments.fees_kobo`, read from Paystack's verify answer), plus the sponsor revenue editors record for house ads (Studio → Payouts → Ad revenue), net of VAT. Refunds processed in the month come off, in proportion to net. A monthly payment counts in the month it was paid. A yearly one is spread over its 12 months (the remainder goes in the first month), so a January yearly sale doesn't all land on January's films. A month whose pool comes out below zero (refunds larger than sales) contributes nothing, and the shortfall is carried into the next month's pool.
3. **How the pool is split:** by qualified watch time (D-090) per title, across every title watched that month. A title's slice is `pool × its qualified seconds ÷ all qualified seconds`. The producer earns that slice × the share in their licence acceptance (D-105). Watch time before the acceptance's start date, or on titles without a producer acceptance, stays with the platform; it is not shared out to other producers.
4. **Premiere tickets go straight to the title's producer** at their share (net of VAT, Paystack's fee and refunds). They are not in the pool. Watch time inside the title's premiere window is left out of the pool, because the tickets already pay for it.
5. **Rounding:** every amount is whole kobo, rounded down per producer per title. What rounding leaves stays with the platform.
6. **The payee is the producer who accepted the licence** (the acceptance's `user_id`).

## D-115 Suspicious watch time is left out (P3, 2026-12-30)

1. **Flags are checked when a run is prepared**, over the month's qualified sessions, and stored (`watch_flags`). A session with any uncleared flag is left out of the pool and the premiere figures, and its minutes appear as "excluded" on the statement.
2. **Rules** (thresholds are settings):
   - `blocked_account`: the account is on the payout blocklist (Studio → Payouts → Fraud).
   - `automation`: the player's user agent says automated or headless (`HeadlessChrome`, `bot`, `crawler`, `python-requests`, `curl`, …), recorded on the session as `automated`.
   - `account_hours`: one account credited more than `FRAUD_MAX_HOURS_PER_DAY` (16) hours in one day; all its sessions that day.
   - `repeat_views`: more than `FRAUD_MAX_VIEWS_PER_TITLE_DAY` (5) qualified views of one title by one account in one day; the views past the fifth.
   - `shared_network`: more than `FRAUD_MAX_ACCOUNTS_PER_NETWORK` (25) accounts qualifying one title from one network in one day. The network is a keyed hash of the client IP's /24 (IPv4) or /48 (IPv6) (`playback_sessions.network_hash`), never the IP itself. The default is high because Nigerian mobile networks put many people behind one address. An admin can clear any flag.
   - `manual`: an admin flags a session or clears one, with a note. Every flag and clear is audit-logged.

## D-116 Producer bank accounts (P3, 2026-12-30)

1. **Producers add their account in Studio → Payouts**: bank and 10-digit account number. Paystack's account resolve returns the account name. The producer confirms that name, and only then is the account saved, with a Paystack transfer recipient (`nuban`). The number is stored encrypted; Studio shows the last four digits.
2. **A step-up check:** adding or changing an account needs the account's password, when it has one.
3. **A 48-hour hold** (`PAYOUT_ACCOUNT_HOLD_HOURS`) on every change, and on a first account added without a password. Until the hold ends, payouts wait, and nothing is sent to either account. The producer gets an email alert straight away (security priority). They can cancel a pending change.
4. **Admins see the name Paystack returned** next to the licensor's name on the run review, and lines whose names don't share a word are marked "name differs".

## D-117 Payout runs (P3, 2026-12-30)

1. **Two steps, admins only:**
   - **Prepare** makes a draft for one ended month. It can be prepared again or discarded until approved. An earlier draft must be approved or discarded first.
   - **Approve** takes the draft's digest, so only the figures reviewed are approved. If the draft was prepared again since, approval is refused (`PAYOUT_RUN_CHANGED`).
   - `PAYOUTS_TWO_PERSON=true` makes a different admin approve than the one who prepared it. It is off by default, so a single-admin team isn't stuck.
2. **Each producer's line** shows:
   - this month's share and the withholding (`PAYOUT_WITHHOLDING_PCT`, D-119);
   - the reserve held back (`PAYOUT_RESERVE_PCT`, 10 %);
   - reserve released since the last run;
   - the balance carried in;
   - what is payable.

   A line is paid when payable reaches `PAYOUT_MINIMUM_NGN` (₦5,000), the producer has an active account, and it isn't on hold. Otherwise the balance rolls over and the line says why.
3. **A per-producer ledger** (`producer_ledger`) records every movement: earning, withholding, reserve held, reserve released, payout, payout returned. The balance is its sum, so a late refund that reduces a month below zero is taken from later earnings and released reserve.
4. **The reserve is released automatically** `PAYOUT_RESERVE_DAYS` (60) days after the run's approval, by the payouts task (Celery beat `payouts.tick`, every 5 minutes), into the balance the next run pays. The same task makes an account change active once its hold has ended, and sends or reads back transfers a lost answer or webhook left waiting.
5. **Transfers:**
   - Paystack Transfers from the Paystack balance, one per paid line, sent by a Celery task after approval.
   - Each line can have only one live transfer (a unique index), and its reference is fixed (`agpay-<YYYYMM>-<line>-<attempt>`), so a repeat call can never pay twice.
   - If an answer is lost (a timeout), the transfer is read back by reference before anything is tried again.
   - A transfer Paystack reports as failed is retried with the next attempt number, up to `PAYOUT_TRANSFER_ATTEMPTS` (3), and only after the failure is read back.
   - After the last attempt, the amount returns to the producer's balance, and the producer and the audit log are told.
   - `transfer.success`, `transfer.failed` and `transfer.reversed` webhooks are checked against Paystack before anything changes.
6. **Audit:** prepare, discard, approve, every transfer state, reserve releases, flags, ad revenue entries and account changes are audit-logged (`payouts.*`).

## D-118 Statements and the accountant export (P3, 2026-12-30)

1. **One statement per producer per approved run**, in Studio → Payouts. Each title line shows views, qualified minutes and excluded minutes, then gross, Paystack fees, the share in percent and the share amount. Below that come withholding, reserve held and released, the balance carried in, net paid, and the transfer reference and status.
2. **The same statement downloads as CSV and as PDF.** The PDF is drawn by a small built-in writer (A4, Helvetica, amounts in "NGN"), with no new dependency.
3. **The accountant export** (admins) is one CSV of every approved run, one row per producer per run, with every figure above.

## D-119 Withholding on producer payouts (P3, 2026-12-30)

`PAYOUT_WITHHOLDING_PCT` is required in staging and production whenever payments are on (`PAYMENTS_PROVIDER=paystack`), with no built-in rate: the owner confirms it with an accountant, and `0` states that nothing is withheld. Left unset, the API refuses to start there (`deploy/check_env.py` says the same). Locally and in tests it reads 0 when unset; CI sets 5. It applies to each month's positive share and is shown on every statement. The platform remits what it withholds; the accountant export totals it per run.

## D-120 Paystack Transfers stand-in (P3, 2026-12-30)

The Paystack stand-in (D-107) also answers bank list, account resolve, transfer recipient, transfer and transfer verify, and signs `transfer.*` webhooks. Account numbers ending in `0000` don't resolve. Test endpoints settle a transfer as success, failed or reversed. Paystack's own Transfers haven't been reached from here: a test-mode run comes before live keys (RUNBOOK → Payouts).

## D-121 Paystack fees in the ledger (P3, 2026-12-30)

`payments.fees_kobo` is what Paystack charged, read from the verify answer (`fees`) when a payment settles or a renewal is recorded. Earlier rows read 0. Fees aren't returned on a refund.

## D-122 Session watermark, v1 (P4, 2026-12-30)

1. **When:** every playback session of a title in its live premiere, and every session of a title whose producer (or an editor) turns on "Watermark every viewing" (Studio → title → Protection, `title_protection.watermark_always`). Guests are marked too: the code is tied to the session, not to a person.
2. **The code** is 8 characters from an alphabet without look-alikes (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`, shown as `XXXX-XXXX`), drawn at random when the session starts (`watermark_codes`, about 8.5 × 10¹¹ codes; a collision is drawn again). It holds **no personal data**: no name, email, phone or account id. It only means something when looked up in our table.
3. **The mapping** (code → session, account, profile, title, episode, device, country, network hash, party, time) is kept `WATERMARK_RETENTION_DAYS` (730) days, then deleted by the daily `protection.daily` task.
4. **Drawing it:** a lazy chunk of the player (`components/player/Watermark.tsx`), loaded only when the session has a code, so `/watch`'s first load grew by 58 B. It is a faint (25 % white) monospace label that moves between eight spots near the edges every 24 s with a linear `transform` (no layout, no repaint of the video), only while the page is visible. It is `aria-hidden`, never takes the pointer, and with reduced motion (OS, the in-app setting or Data Saver) it doesn't slide; it jumps to a new spot once a minute.
5. **Honest limit:** this is a player overlay. A determined pirate can crop, blur or paint it out, or record from a player we don't control. It deters casual screen recording and traces the leaks most people make; it isn't proof against all of them. Studio says so beside the switch. The stronger option is D-127.

## D-123 Leak trace, premiere block and suspension (P4, 2026-12-30)

1. **Leak trace** (Studio → Protection, admins only): a code seen in a pirated copy (any case, with or without the dash or spaces) shows the session (device, country, network hash, start, last seen, end, time watched, party) and the account (name, email, joined, how many watermarked sessions, current restrictions). Every look-up is audited as `protection.trace`, found or not; look-ups are limited to 60 an hour per admin.
2. **One click: "Block from premieres and suspend"**, with a reason (kept in the audit log):
   - the premiere block (`premiere_blocks`) refuses premiere playback and ticket checkout with `PREMIERE_BLOCKED`;
   - the suspension sets `users.suspended_at`, revokes every session at once, refuses sign-in (`ACCOUNT_SUSPENDED`, and Google sign-in returns to `/login?error=suspended`) and every API call that needs the account;
   - the account holder gets an `account_restricted` email (security priority) saying what happened, without the code or the copy.
   Each can also be done alone through the API, and lifted from the same panel; all of it is audited (`protection.premiere_block`, `protection.suspend`, `protection.premiere_unblock`, `protection.reinstate`).
3. **Staff can't be restricted here** (`CANNOT_RESTRICT_STAFF`): their role is removed first, by an admin, in Users and roles. Admins can't restrict themselves.
4. **Not automatic:** tickets already bought aren't refunded (an editor refunds them in Payments, D-113). A realtime socket that is already open (a circle or a party) isn't cut at once: it fails its next authorisation, at its next reconnect or heartbeat.

## D-124 Piracy reports and takedown cases (P4, 2026-12-30)

1. **"Report a pirated copy"** on every title page (below the fold, loaded with the other deferred sections): the link, the platform (worked out from the link unless the viewer picks one) and an optional note. Accounts only, 10 a day each. The platform is never told who reported.
2. **One case per copy:** a link is normalised before it is compared (`www.`/`m.`/`vm.` dropped, `youtu.be` and Shorts expanded to `watch?v=`, tracking parameters and fragments dropped, the query sorted, then hashed), so "the same video" under another spelling joins the same case. Each account counts once per case. The server never opens a reported link; Studio shows it as text, not as a link.
3. **Producers** ask for a takedown of their own titles (Studio → Protection → Takedowns, 50 a day) and follow their titles' cases, with notes. **Staff** (editors, moderators, admins) see every case and change its status.
4. **Statuses:** new → reviewing → notice sent → removed, or rejected (the platform refused) or dismissed (not a copy). The dates of notice sent, removed and closed are recorded; the queue shows open cases by default and filters by status and platform (YouTube, Telegram, Facebook, TikTok, websites). A removed copy reported again reopens; a rejected or dismissed one stays closed until staff reopen it. Every change is an event on the case and in the audit log (`takedown.*`).

## D-125 Takedown notice drafts (P4, 2026-12-30)

Staff can prepare a notice for a case: a platform-specific draft (subject, body, and where to send it: YouTube's copyright webform, dmca@telegram.org, Meta's copyright form, TikTok's IP report form, or a site's abuse contact) filled with the title, the year, the licensor and the link. Its first line says **"DRAFT: to be reviewed by counsel before it is used. Not legal advice."** The lawyer reviews the wording before the first one is used. Afterglow never sends a notice: staff copy it (recorded on the case) and send it themselves, signed in to the rights owner's or our own platform account, then mark the case "notice sent". The sender's name and email come from `TAKEDOWN_CONTACT_NAME` and `TAKEDOWN_CONTACT_EMAIL`, or stay as placeholders.

## D-126 Daily YouTube search (P4, 2026-12-30)

1. **What:** at 04:17 UTC each day (`protection.daily`), for published titles, oldest-searched first, one YouTube Data API v3 search (`"<title>" full movie`, or `full episode` for series), then one batch call for the videos' lengths.
2. **Only suspects are listed:** the video's name contains the title's name as whole words, it is long enough to be the film (at least 20 minutes and 40 % of the runtime; 15 minutes for an episode), and it isn't on one of our own channels (`YOUTUBE_OWN_CHANNEL_IDS`). Trailers and clips don't qualify.
3. **Quota:** the free quota is 10,000 units a day; a search costs 100 and a lengths call 1. `YOUTUBE_DAILY_SEARCHES` (40, at most 95) caps searches per Pacific day (YouTube's quota day), counted in Redis before each call; a quota error stops the run until the next day.
4. **Nothing is filed automatically:** staff dismiss a suspect or open a case from it (source "YouTube search"), then follow D-124/D-125. Admins can run the search now. Without `YOUTUBE_API_KEY` it is off and Studio says so. Tests and CI use a stand-in (`app.integrations.youtube.stub`); the real API hasn't been reached from here.

## D-127 Forensic watermarking: the stronger future option (P4, 2026-12-30)

**Not built.** Recorded so the choice can be made later with numbers.

1. **How it works (A/B segment variants):** every rung of the ladder is encoded twice, as variant A and variant B, which differ only by an invisible mark embedded in the picture. Each session's playlist picks A or B per segment from the bits of its session id, so every viewer gets a unique sequence. A leaked recording is decoded segment by segment back to the bit sequence, and so to the session. Cropping, blurring or re-encoding doesn't remove it, unlike D-122.
2. **What it needs here:** we already have the full 240p–1080p H.264 ladder in aligned 4–6 s segments (Increment 7) and an edge that signs each path (D-075), so the change is: an embedder in the encode step, the B ladder, and per-session playlists at the edge (a Worker choosing A/B per segment, no new servers). Plus a detector to read a leak, which comes with the embedder.
3. **Rough cost:**
   - **Storage:** about 2× the ladder. A 100-minute film's ladder is roughly 8 GB, so about 8 GB more per film: about US$0.12 a month per film on R2 (US$0.015/GB-month), US$12 a month for 100 films. Egress from R2 is free.
   - **Encoding:** about 2× the encode time on the low-priority queue, the same servers.
   - **Edge:** a few milliseconds of Worker time per playlist request, within the existing Workers plan.
   - **The embedder and detector are the real cost.** Open-source embedders aren't robust enough to rely on; commercial ones (for example NexGuard, Verimatrix or ContentArmor) are licensed per title, per viewer or per year, and priced on quote. Expect thousands of US dollars a year at the smallest scale; get quotes before deciding.
   - **Limits:** a 64-bit id needs about 64 segments (about 6–7 minutes) of the copy to read, more with error correction (10–15 minutes); a short clip can't be traced. It is worth it when premieres earn enough that a leak costs more than the licence.

## D-128: Appeals against a leak-trace restriction (P4 follow-up)

- **What the holder is told.** Every restriction from a leak trace emails the holder what was done, the admin's reason in the admin's own words, and an "Appeal this decision" link. The reason field in Studio says the holder reads it, and its default no longer names the watermark code (the code is still kept in the audit log).
- **The link is the credential.** A suspended holder can't sign in, so the link carries a random single-use token (32 bytes). Only its SHA-256 is stored. It is valid for 60 days (`APPEAL_WINDOW_DAYS`) and works for one appeal. A newer restriction issues a new link, and the unused earlier one stops working. The appeal pages are rate-limited per IP (30 an hour) and show nothing beyond the restriction and its reason: no email address or other account detail.
- **Decision.** Sent appeals wait in Studio → Protection → Appeals, oldest first, for an admin. **Overturned** lifts what that restriction did (suspension and/or premiere block). **Upheld** keeps it. The admin's note is sent to the holder in the outcome email. Sending and deciding are audit-logged (`protection.appeal_sent`, `protection.appeal_overturned`, `protection.appeal_upheld`). Only admins see appeals.
- **Kept until the account is deleted.** Appeals have no retention period of their own yet: an open question for counsel in [PRIVACY_NOTES.md](PRIVACY_NOTES.md), with the watermark records and their 730-day retention.


## D-129: Food ordering through the Chowdeck MCP server, discovered at run time (P5)

- **Integration.** Food ordering talks to Chowdeck's MCP server (`CHOWDECK_MCP_URL`, sandbox `https://console-api.chowdeck.com/mcp` first) over Streamable HTTP, as the customer, with the customer's own OAuth token (`backend/app/integrations/chowdeck`). Nothing about food reaches the video path. It is off unless `FOOD_ENABLED=true` (API) and `NEXT_PUBLIC_FOOD_ENABLED=true` (web).
- **Tools are discovered, never hardcoded.** After linking, the API calls `tools/list` (cached 10 minutes per account) and gives each tool a role from its name and input schema: addresses, restaurants, menu, add to cart, view cart, and the five named steps (`prepare_checkout`, `confirm_checkout`, `get_checkout_status`, `get_order_status`, `get_order_timeline`). Arguments are filled only from the tool's declared properties (an `_id` field matches a known id by its suffix). If Chowdeck renames or drops a tool, the step says "Chowdeck doesn't offer this step right now" (`FOOD_TOOL_MISSING`) rather than guessing.
- **Not yet confirmed against Chowdeck.** The sandbox refuses our authorisation request with "This app could not be verified" until Chowdeck accepts our client metadata document (D-130), so `tools/list` hasn't been read from here. The tool names other than the five named ones, and the role rules, are fitted to the stand-in (`app.integrations.chowdeck.stub`) and must be checked against the real list once linked.
- **CI** uses the stand-in, which mirrors the sandbox's OAuth (client ID metadata document, PKCE, single-use codes, rotating refresh tokens) and has an order console: pending or paid payments, payment outcomes, order steps and token expiry.

## D-130: Linking Chowdeck accounts and keeping their tokens (P5)

- **Settings → Connected apps → Link Chowdeck.** OAuth 2.1 authorisation code with PKCE (S256), the `state` kept 10 minutes in Redis and used once, the `iss` checked, and the `resource` parameter set to the MCP URL. We never see or ask for Chowdeck credentials: the person signs in on Chowdeck's page.
- **Our client id is a URL:** Chowdeck has no client registration and supports client ID metadata documents, so the client id is `{PUBLIC_API_URL}/api/v1/food/client.json` (`CHOWDECK_CLIENT_ID` to override), a public JSON document naming Afterglow and the one redirect URI.
- **Tokens are encrypted per user** with `DATA_ENCRYPTION_KEY` (the same sealing as TOTP secrets) in `food_links`. They are refreshed a minute before expiry or after a 401, with a Redis lock so two requests don't both refresh. A rotated refresh token replaces the old one. If the refresh is refused, the link is deleted and the person is asked to link again (`FOOD_LINK_EXPIRED`).
- **Unlink** deletes both tokens at once. Chowdeck advertises no revocation endpoint, so the token stays valid at Chowdeck until it expires; the person can also remove Afterglow in their Chowdeck account. Linking and unlinking are audit-logged (`food.linked`, `food.unlinked`).
- **Who can order:** signed-in accounts only, never kids profiles (`FOOD_KIDS`), as the spec's food rules require.

## D-131: Only a person's tap places an order, and "paid" only when Chowdeck says so (P5)

- **The flow:** "Hungry?" (player, title page, party room) → address → restaurant → menu → cart → `prepare_checkout`. The price is shown with every line, every fee, the total and the arrival estimate, all from Chowdeck's answer, as integer minor units formatted by the answer's currency. A quote without a whole-number total and a currency is refused (`FOOD_QUOTE_UNCLEAR`), never guessed.
- **Placing:** only `POST /food/quotes/{id}/place`, with an `Idempotency-Key`, calls `confirm_checkout`. The quote is single use and holds 15 minutes (`FOOD_QUOTE_EXPIRED`). A repeated tap returns the same order. If the call to Chowdeck fails mid-way we answer `FOOD_PLACE_UNKNOWN` and don't retry on our own, so the person checks Chowdeck rather than risking a second order. The checkout tools can't be called through the general tool route (`FOOD_USE_CHECKOUT`), nor can any tool whose name looks like paying or placing.
- **Payment:** after placing, the API calls `get_checkout_status`; the order is `paid` only when that says so. Until then it is "Waiting for Chowdeck to confirm your payment", with Chowdeck's payment page linked if it gave one (https only).
- **Tracking:** the order pill polls our API every 20 s while the tab is visible (60 s after an error), and our API asks Chowdeck at most every 15 s per order. It stops when the order is delivered or its payment failed. It never touches the video element, and the whole food UI is a lazy chunk: on /watch only the import is in the first load (+204 B).
- **Kept:** the order's Chowdeck references, total, currency, payment state, status and timestamps (`food_orders`). No address, no dishes and no payment details.

## D-132: Glow can fill the cart, never order (P5)

"Let Glow pick" in the menu step chooses one main per person (the party's size in a party, otherwise one) and the same number of drinks, at most six of each, and adds them with the cart tool. It says so in a note, and the person still sees the quote and taps Place order. Glow has no route to the checkout tools (D-131).

## D-133: Food in watch parties (P5)

Each member orders on their own linked Chowdeck account, with their own cart, address and payment: there is no shared cart or host-pays yet (the spec's group order waits for a Chowdeck group feature). Opening the food sheet in a party doesn't pause or nudge the shared playback. A member may tick "Tell the party I ordered": once the order is paid, the party chat gets a system note "{name} ordered food 🍔", with no address or dishes. Only someone in the room can attach an order to a party (otherwise `PARTY_NOT_FOUND`).

## D-134: The data export covers every table about a person, enforced by a test (owner decision)

- **What's in it:** `GET /me/export` (Settings → Export my data) keeps its sections and adds `records`: the rows of every table that holds data about the person, by table name. Playback sessions, watermark code records, watch flags on those sessions, piracy reports, restriction appeals, food links and orders, payments, payment events, subscriptions, tickets and ticket packs, notifications and email log, parties hosted, joined and chatted in, Movie Circle rows, sign-in sessions and devices, roles, film requests, producer applications and licence acceptances, uploads, and for producers payout accounts, lines, transfers, earnings, ledger and demo stats.
- **Left out, and named:** credentials (password hash, sign-in, email-link and appeal tokens, two-step secrets and backup codes, Chowdeck tokens, the Paystack subscription token, the full bank account number) and private storage keys. `withheld` lists each column and what it is. The appeal of a leak suspension still works without the token being in the export.
- **Other people stay out:** every column that points at a person has one of three roles in `app/modules/users/export.py`. *owner* columns find the person's rows. *actor* columns (staff who decided, banned, refunded or flagged; the person who sent an invite) are dropped from exported rows and never used to find rows. *other* columns (whom the person blocked) stay in their rows but never find rows, so nobody learns who blocked them. The audit log gives what the person did (action and kind of thing, not whom) and what was done to their account (with the details, not who did it).
- **Tables reached through a parent** (ticket packs through payments, payment events by payment reference, payout transfers through payout lines, watch flags through playback sessions) are listed in `VIA`. Kept out on purpose, with reasons in `NOT_EXPORTED`: party join codes, refund rows (the payment rows carry the refund state), unverified sign-ups, takedown case history and the catalogue's media files.
- **The test** (`tests/test_account_export.py`) fails when a column refers to a person (a foreign key to `users` or `profiles`, or a name like `…user_id`) without a role; when a table hanging off an exported table is neither exported nor explained; and when an exported column looks like a secret (hash, token, encrypted value, storage key) without being withheld or cleared. A behavioural test inserts the named records for two people and checks each person gets only their own, with no secret values.
- **Not in it:** data outside the database: short-lived Redis keys (rate limits, the 15-minute food quotes, playback heartbeats), application logs, the email provider's and Paystack's own records, and backups (D-097). The export is built in one request; at this scale that is quick, but a very long history would need a background job and a download link.


## D-135: Who can use Community, and how private groups stay private (Increment 11)

- **People** are shown by an opaque person id (`pu_…`, the same one party invites use) with the profile name and avatar they joined or posted as; never an email or account id.
- **Accounts with a profile only.** Kids profiles can't use groups, follows or reviews (`COMMUNITY_KIDS` 403), but they may rate titles (a star rating carries no text). Guests may list and open public groups' cards (spec 8.2: browse, never post); everything else needs an account.
- **Writing** (posts, replies, reviews) needs a verified email, an account that is not closing, and no Movie Circles posting pause (`COMMUNITY_PAUSED`, with `details.until`): one pause covers circles, party chat and groups.
- **Private groups** read as not found (`GROUP_NOT_FOUND` 404) to anyone who isn't a member, so their names and existence don't leak. The invite link is `/groups/join/{id}.{token}`: the server keeps a keyed hash to check it and a sealed copy (`DATA_ENCRYPTION_KEY`) so owners and admins can see and copy it again. Regenerating it makes the old link fail (`GROUP_INVITE_INVALID` 404). Groups hold up to 500 members (`GROUP_FULL`); the owner can't leave without handing over first (`OWNER_CANNOT_LEAVE`).
- **Roles:** owner, admin, member. Admins remove members and posts and regenerate the link; only the owner changes roles (`GROUP_OWNER_ONLY`). Making someone else owner makes the old owner an admin. Ten new groups a day per account. When an owner's account is erased (D-066), each group they own passes to its longest-standing admin, or else its longest-standing member; a group with nobody left is deleted.

## D-136: Posts in groups (Increment 11)

- **Kinds:** message, movie card, poll (2–6 options, one vote each, changeable) and debate (a hot take; Agree/Disagree sides; replies split by side; a reply takes your side if you hadn't picked one). **Clips in groups wait for Increment 14** (clips), so the API takes no clip posts and the web app hides the Clip option when Community is on the real API; the preview keeps it.
- **Word filter** (D-077's blocked words, `COMMENT_FILTERED`), **slow mode** of 2 s per person (`SLOW_MODE` 429) and 60 posts an hour.
- **Movie cards** show only titles the reader may watch (territory, age, licence dates); a card for a title the reader can't see is left out of their list, not shown broken. A title without artwork gets the procedural poster.
- The chat shows the latest 100 posts; debate replies the latest 200 per debate. Spoiler flags as in circles (tap to reveal).

## D-137: The `group:{id}` channel (Increment 11)

- **Members only**, over the same gateway as circles and parties (D-077). On subscribing, a client gets the events after the `last_event_id` it read with the posts, then `subscribed`.
- **Events:** `post` (a message, sent as is), `changed` (a card, poll, debate, vote or reply: each reader's view differs, so the client reloads the posts) and `post_removed`. A post by someone the reader blocked isn't sent to them; one by someone they muted becomes `changed`, so it reloads folded. Data Saver batching doesn't apply to groups.
- **Polling fallback:** `GET /groups/{id}/events?since=` (members only, rate-limited like circles), used when sockets don't work.

## D-138: Follows, blocks and mutes (Increment 11)

- **Follow** is one way and needs no approval. People appear in "People" (`GET /people`) when there's a relationship: follows either way, group co-members, party contacts, blocks or mutes; never people who blocked you or closing accounts. No search of all accounts.
- **Block** reuses circles' `user_blocks` (one block list everywhere): it ends follows both ways, hides the other person's posts and replies, and stops their party invites. **Mute** only folds their posts in groups.
- **Party invites:** party contacts now include people you follow. An invite arrives straight away when the invitee follows the host (otherwise it's a Party request, D-083). A party started for a group invites every other member as people the host is related to: blocks, "nobody can invite me", unverified and closing accounts still get nothing, and a group with more than 30 other members is refused (`GROUP_TOO_LARGE_FOR_PARTY` 409) rather than cut short. Members still join by accepting or with the code.

## D-139: Reports and the Studio queue (Increment 11)

- **Report** a post, a debate reply, a review or a person (spam, harassment, hate, unmarked spoiler, something else). One open report per person per target; you can't report yourself; 20 reports an hour.
- **Studio → Moderation → Community reports** (moderator role) shows each report's target, an excerpt, the reason and the reporter's note. It never names who reported. **Remove** hides the content (posts, replies and reviews); a person can only be dismissed here (account action stays with the operator, RUNBOOK). Either action settles every open report of the same target and is audit-logged (`community.report.remove` / `.dismiss`).

## D-140: Ratings and reviews (Increment 11)

- **Per profile**, 1–5 stars. A review needs a rating first (`RATING_REQUIRED` 422), one per profile per title, editable and deletable; it takes the rating at the time it is saved. Reviews list newest first with a cursor, 20 a page; reviews by people you blocked are left out.
- **No "helpful" count** (it was a preview-only number with nothing behind it); removed from the types, the mock and the title page.
- **The title's average and count** move with each rating in one SQL statement (a new rating adds to the count; a changed one moves only the average). Cached catalogue answers catch up within their TTL (D-067): one rating isn't worth making every cached page stale at once. Ratings of an erased account or a deleted profile leave the average (D-141).

## D-141: Erased ratings leave the average (Increment 11 follow-up)

- When the scheduled purge erases an account, or a person deletes a profile, its ratings are deleted and each affected title's average and count are recomputed without them, in the same transaction: `avg = (avg × count − removed total) / (count − removed)`, the count never below 0 (average 0 when none are left).
- Recomputed from what is removed rather than re-averaged from the rating rows, because a title's count also holds ratings from before rows were kept (the seeded figures). Cached catalogue pages catch up within their TTL, as for any rating (D-140).

## D-142: Bounces, complaints and the suppression list (Increment 12)

- **Brevo webhook** `POST /api/v1/email/webhooks/brevo`. Brevo signs nothing (no HMAC), so the webhook is set up with **bearer authentication** using `BREVO_WEBHOOK_TOKEN` (a long random secret; `401 WEBHOOK_UNAUTHORISED` otherwise, bodies over 256 KB `413`). Events: hard bounce and invalid → suppressed for good; spam complaint and blocked → suppressed until the person resumes; soft bounces → suppressed after **3 within 30 days** (one bad day never stops security email); Brevo's own "unsubscribed" → every non-security email category off, no suppression.
- **The list holds a keyed hash of the normalised address** (HMAC with the server key), never the address, so it cannot be read back into a mailing list. `deliver` checks it before every send: a suppressed address gets **nothing, security email included** (sending to a dead or complaining address would hurt the domain's reputation for everyone). The send is recorded as `suppressed`.
- **Settings → Notifications** shows a banner when the person's address is stopped, with why. "Start sending email again" works for spam, blocked and soft bounces (`POST /me/email-status/resume`); a hard bounce or invalid address can't be resumed from the app (`409 EMAIL_ADDRESS_UNDELIVERABLE`).
- **`python -m app.cli email-domain-check [domain]`** reads SPF, DKIM (Brevo's `brevo1`/`brevo2` CNAMEs, or a legacy `mail._domainkey` key), DMARC and Brevo's ownership code over DNS and reports each in plain language with the fix; exit 1 on any failure.

## D-143: Daily digest, the daily cap, unsubscribe and the preference centre (Increment 12)

- **Security email always goes at once** (verification, reset, new device, account changes). Party invites and cancellations go at once when the party starts before the next digest; reminders and "party is live" at once. **Everything else is batched into one digest per person a day** at `EMAIL_DIGEST_HOUR` (08:00 by default) in their quiet-hours time zone, moved to the end of quiet hours if it would fall inside them. A digest shows up to 12 items plus "And N more"; items whose category was turned off since are dropped. Nothing is emailed in quiet hours.
- **The cap**: Brevo's free 300 a day. Bulk email (digests) stops at 300 − 40 security reserve − 60 party reserve = 200; party email at 260; security never stops. The warning fires at `EMAIL_CAP_WARN_PERCENT` (80 %) **of the bulk room** (160 sent), not of 300, because bulk is already held from 200 on. Studio → System health shows today's count, level, room left per kind, held emails and the waiting digest; `python -m app.cli email-status` prints the same.
- **Unsubscribe**: every non-security email carries `List-Unsubscribe` (an API URL) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), so mail apps show their own button and POST to it. The footer has "Email settings" (the preference centre, `/email/preferences?token=`) and "Unsubscribe" (the same page with `&unsubscribe=1`, which asks once). Links are signed with the server key, name one account and one scope (a category, `digest` or `all`), need no sign-in and can only change email preferences.
- **Caveat until a real send is checked:** Brevo's API documents `headers` as "custom headers (not the standard headers)". Whether `List-Unsubscribe` passes through unchanged must be checked on a real test send (RUNBOOK). The footer links work either way.

## D-144: New-device sign-in email and "This wasn't me" (Increment 12)

- A browser gets a random `ag_device` cookie (httpOnly, two years, SameSite=Lax); the server keeps only its keyed hash per account. A sign-in (password or Google) from a browser the account hasn't used before emails **"New sign-in to your Afterglow account"** with the device and time, if the account is verified and already knows another device (the very first sign-in, and sign-up, warn no one).
- **"This wasn't me"** (`/account/not-me?token=`, 7 days) acts only on its button, never on opening (mail scanners open links): every session ends, the remembered devices are forgotten, the account's other not-me links are spent, a password reset is emailed if the account has a password, and `account.not_me` is audit-logged.

## D-145: Web push of our own (Increment 12)

- **No third-party push service**: RFC 8291 payload encryption and RFC 8292 VAPID signing in `integrations/push`, keys from `python -m app.cli vapid-keys`. Without keys, push is off (`/push/config` says so, subscribing is `409 PUSH_UNAVAILABLE`).
- **Opt-in after a click only**: Settings asks the browser for permission when "Turn on push in this browser" is pressed, never on load. Up to 10 browsers per account (the oldest drops off), listed with a Remove button. Endpoints must be HTTPS on a known push service host (`PUSH_SERVICE_HOSTS`: FCM, Mozilla, Apple, Windows), so the server never posts to an address a client made up.
- **Per category** (the Push column in Settings), **quiet hours** hold push, and **Data Saver profiles get no push unless that browser ticked "Also when Data Saver is on"**. A push carries title, body, link and a tag; a group's notices replace each other on the phone (one tag per group). Subscriptions the push service reports gone (404/410) are deleted; five failures in a row also remove one.
- **iPhone and iPad** support web push only for a site added to the Home Screen (iOS 16.4+): there Settings shows how to add Afterglow instead of the button.

## D-146: Grouped notices and the notification centre (Increment 12)

- Posts in a group become **one notice per group**: "5 new posts in Lagos Movie Club", with the latest author and a preview (spoilers hidden). Each post raises the count, moves it to the top and makes it unread; reading it (opening it, opening the group or "Mark all as read") starts the next count at 1. The author, people who muted or blocked them, and closing accounts are not told. Push only for the first post of a count, so a busy group buzzes once.
- **Nothing is read by opening the centre** (it used to mark everything read): a notice is read when it is opened, or with **Mark all as read**. The bell polls `GET /notifications/unread`, a count only.
- The notification UI stays lazy: the bell's panel, push settings, the email banner and the Studio email card are separate chunks, and the push and email client (`lib/api/notify.ts`) loads only where it is used. `/watch` first-load JS did not grow (164,965 B before, 164,963 B after).
