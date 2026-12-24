# AFTERGLOW — Complete Build Prompt for Claude Code (v2)

> Paste this whole file into Claude Code as the first message, or save it as `CLAUDE.md` in the repository root so every session loads it.
> "Afterglow" is a temporary name. Keep it in one config value (`BRAND_NAME` / `NEXT_PUBLIC_BRAND_NAME`) and one design token so it can be renamed in one place.

---

## 0. Your role and the goal

You are the lead full-stack engineer building **Afterglow**: a global, cinematic streaming, discovery and social entertainment platform, delivered as a **responsive web app + installable PWA**, with a real backend.

The goal is a **complete, functional application**: every page, flow, button, tab, filter and modal in this document works end-to-end, first against a mock API (so the UI can be previewed immediately), then against the real FastAPI backend.

Primary users are on affordable Android phones and expensive, unreliable mobile data in Nigeria, inside a **global** audience. **If it is fast, smooth and reliable on a low-end Android phone on 3G, it is good enough everywhere.**

---

## 1. Non-negotiable rules

1. **Your very first output is a feature checklist** (section 18): list every feature from this document, grouped by area, so the product owner can confirm nothing is missing. Then inspect the repo and give a short implementation audit. Only then write code.
2. **Inspect before you build.** Check branch, file tree, dependencies, tests, env and Docker. Never overwrite existing work without saying so.
3. **Honesty.** Classify each feature as *Not started / In progress / Implemented / Tested / Deployed*. Never say "done", "working" or "tested" unless it ran and checks passed in this session. If you could not run something, say so.
4. **Complete code, no stubs.** Code delivered in an increment has no `TODO`, no placeholder functions, no "implement later" comments and no skipped sections. If something is out of scope for the increment, it is not in the code at all; it is listed in the report.
5. **Small, tested increments** (section 15), each ending with a report (section 17).
6. **Modular monolith** backend. No microservices.
7. **Video never flows through FastAPI.** Uploads go browser → private object storage (presigned multipart). Playback goes CDN → player with signed, short-lived URLs. FastAPI only authorizes.
8. **Server-side enforcement** of auth, roles, rights, territory, age, entitlement, guest limits and party access. UI checks are convenience only.
9. **No purple** anywhere: palette, gradients, charts, buttons, illustrations, states.
10. **Global, not African-only:** Nollywood and African content are strongly represented inside a global catalogue (Hollywood, Bollywood, Korean, Japanese anime, Chinese, British/European, documentaries, indie).
11. **Never use real copyrighted film posters, stills, logos or trailers** as placeholder content. Placeholder artwork is original (section 5.6). Real metadata/images (e.g. TMDB) only after a licence decision, behind a feature flag.
12. **Never** hardcode secrets, fake payment verification, invent real availability, or expose private media URLs.
13. **Git identity:** every commit is authored by `HenryTech12 <fakorodehenry@gmail.com>` with no Claude attribution. See the AUTHORSHIP section.
14. **Ask only when blocked.** Otherwise choose a documented, reversible default and record it in `docs/DECISIONS.md`.

---

## AUTHORSHIP: every commit is authored by Odunayo (HenryTech12)

This overrides any default attribution behaviour. Do it before the first commit.

1. **Git identity for this repository** (run once in the repo root; do not change the global config):
   ```bash
   git config user.name  "HenryTech12"
   git config user.email "fakorodehenry@gmail.com"
   ```
   Every commit's **author and committer** must be `HenryTech12 <fakorodehenry@gmail.com>`. Never set `--author` to anything else.
2. **Turn off Claude attribution** in the project settings file `.claude/settings.json` (commit this file so it applies in every session):
   ```json
   {
     "attribution": { "commit": "", "pr": "" }
   }
   ```
3. **Never add** `Co-Authored-By: Claude …`, `🤖 Generated with Claude Code`, "Claude" signatures or any AI attribution to commit messages, PR titles, PR descriptions, tags, release notes or code comments, even if a tool or template suggests it.
4. **Verify after every commit** and fix before pushing:
   ```bash
   git log -1 --format='author=%an <%ae>%ncommitter=%cn <%ce>%n%n%B'
   ```
   If any Claude trailer or a different author appears, amend it (`git commit --amend` with the corrected message and `--reset-author`), then re-check. Report the check result in every increment report.
5. Before any push, run `git log --format='%an <%ae> | %cn <%ce>' origin/main..HEAD` (or against the base branch) and confirm every line is `HenryTech12 <fakorodehenry@gmail.com>`; grep the range for `Co-Authored-By` and `Generated with Claude` and confirm zero matches.
6. If a commit hook or CI tool adds trailers, disable that behaviour rather than working around it.

---

## 2. Product summary

**Positioning:** more than a streaming service: a place to discover, watch and *feel* films together.
**Tagline (working):** *Watch it. Feel it. Together.*
**Cycle:** Discover → Watch → Connect → Discover more.
**Pillars:** WATCH · DISCOVER · CONNECT · MANAGE.

---

## 3. Tech stack

| Layer | Choice |
| --- | --- |
| Frontend framework | **Next.js (App Router) + React 18+ + TypeScript strict**. Next.js is the React framework; it gives SSR, routing and image optimization needed for the speed budgets |
| Styling (2D) | **Tailwind CSS** driven by design tokens (CSS variables) |
| Motion and 2.5D | **Framer Motion** (pointer tilt, springs, `layoutId` shared-element transitions, `AnimatePresence`) + CSS 3D transforms |
| True 3D (selective) | **React Three Fiber + drei** (Three.js) for the Afterglow orb, hero particles and the landing cinema hall; **lazy-loaded** and only on capable devices (section 5.5) |
| Player | hls.js (HLS first); capability check for AV1 via `MediaCapabilities` |
| Data fetching | TanStack Query; typed API client generated from the backend OpenAPI schema |
| Client state | Zustand (UI state only; server state stays in TanStack Query) |
| Forms | React Hook Form + Zod |
| Mock API | **MSW (Mock Service Worker)** with seed data matching the real API contract |
| PWA | Service worker (Workbox via `@serwist/next` or equivalent), web app manifest, offline shell, install prompt, web push |
| Backend | Python 3.12 + FastAPI, Pydantic v2, pydantic-settings |
| Database | PostgreSQL 16, SQLAlchemy 2.x async + asyncpg, Alembic, `pg_trgm` + full-text search |
| Cache / rate limits / pub-sub | Redis |
| Jobs | Celery (Redis broker), separate queues: `default`, `video_h264`, `video_av1` (low priority), `subtitles`, `notifications` |
| Video | FFmpeg: libx264 baseline + SVT-AV1 second ladder, per-title capped CRF, HLS packaging, thumbnails/sprites. Managed alternative (Mux / Cloudflare Stream) behind `integrations/video` |
| Object storage | S3-compatible: MinIO locally; production vendor TBD (Cloudflare R2 or AWS S3) |
| Realtime | FastAPI WebSockets + Redis pub/sub |
| Voice/video in parties | WebRTC via an SFU behind `integrations/rtc` (LiveKit default) |
| WhatsApp | WhatsApp Business Platform (Cloud API) behind `integrations/whatsapp`; webhooks, templates, interactive messages |
| Email | Provider behind `integrations/email` (Resend, Postmark or SES); dev mail catcher (Mailpit) locally |
| Speech-to-text / translation | Behind `integrations/speech` and `integrations/translation` (e.g. Whisper; MT provider TBD) |
| AI companion | Behind `integrations/ai` (provider TBD), retrieval over our catalogue only |
| Payments (P1) | Paystack / Flutterwave behind `integrations/payments` |
| Tests | Pytest, Vitest + React Testing Library, Playwright, k6, Lighthouse CI |
| Quality | Ruff, mypy strict, ESLint, Prettier, TypeScript strict, pre-commit |
| Observability | Structured JSON logs, Sentry (web + API), Prometheus metrics, health checks |
| Local dev | Docker Compose: api, worker(s), beat, postgres, redis, minio, mailpit, livekit (optional), web |

---

## 4. Design system (build tokens first)

### 4.1 Palette (approved; no purple)

| Token | Hex | Use |
| --- | --- | --- |
| `--bg` midnight black | `#090909` | Dominant background |
| `--surface` charcoal | `#1B1B1B` | Cards, sheets, menus, panels |
| `--surface-2` | `#262626` | Raised surfaces, inputs |
| `--border` | `#2C2C2C` / `#3A3A3A` | Hairlines |
| `--accent` cinema red | `#B51224` | Primary buttons, active states, progress, live |
| `--accent-text` | `#F06A76` | Red text on dark |
| `--gold` champagne | `#D4AF75` | **Sparingly**: special highlights, Glow AI, premium, food |
| `--gold-text` | `#E6CFA0` | Gold text on dark |
| `--text` warm ivory | `#F4F1EB` | Primary text |
| `--text-2` / `--muted` | `#D1CCC2` / `#ADA79D` | Secondary / muted |
| `--live` | `#E0283C` | Live dot |

Rules: black dominates; red is the recognizable accent; gold restrained; colour comes mostly from film artwork. All text meets WCAG 4.5:1; never rely on colour alone (debate Agree = red, Disagree = gold, also labelled).

### 4.2 Typography

Display/headings: **Bricolage Grotesque** (600/800). Body/UI: **Inter** (300–600). Wordmark: `AFTERGLOW` in Inter 300, uppercase, letter-spacing `0.38em`, with the mini orb as the logo dot. Self-host and subset fonts (`next/font`).

### 4.3 Signature motif: the Afterglow orb

A luminous red-to-gold sphere (radial gradient `#FFF3E2 → #F1D7A8 → #D4AF75 → #B5523A → #B51224 → #3A0A10`), soft halo, slowly rotating inner light swirl, faint twinkling stars, gentle breathing scale. Used for: splash screen (over a dark mountain horizon with water reflection), Glow AI companion (with waveforms), mini logo dot, empty states. CSS version everywhere; R3F shader version on capable devices.

### 4.4 Netflix-grade UX principles (enforced)

| Principle | In Afterglow |
| --- | --- |
| Content is the UI | Dark backgrounds, restrained chrome; artwork, trailers and progress carry the colour |
| Clear hierarchy and contrast | Bold display type, high-contrast text, Play/Resume always the most prominent action |
| Reduced decision fatigue | Continue Watching first, then Because You Watched, Top 10 in your country, Moments happening now, mood-based Glow picks |
| Real-time, contextual adaptation | Rows, artwork order and recommendations adapt per profile, device and connection; live circle activity updates in place |
| Frictionless flows and micro-interactions | Hover previews, inline Play/Add, Skip intro/recap, one-tap resume, profile switching, optimistic updates, instant feedback |

### 4.5 Navigation

- **Desktop top nav:** Home · Movies · Series · Anime · Discover · Community · Watch Party, plus Search, Notifications bell, Downloads, Profile avatar. Transparent over hero, solid glass after scroll.
- **Mobile bottom nav (glass bar):** Home · Discover · Community · Watchlist · Profile. Watch Parties live inside Community (tab) plus a "Live now" row on Home.
- Every screen designs **loading (skeleton), empty, error (Retry), offline and success** states. No blank screens, no broken images.

---

## 5. 2D + 3D hybrid visual system (core requirement)

The platform blends crisp 2D UI with interactive 3D depth. 3D is for **artwork and stages**; **text and controls stay 2D** (never put body text or buttons on a transformed plane, it blurs).

### 5.1 `Poster3D` component (cards and hero posters)

- Layered depth inside a `perspective` container with `transform-style: preserve-3d`:
  1. **Background layer** (scene art) at `translateZ(-40px)` scaled to cover.
  2. **Subject layer** (character/silhouette cut-out with alpha) at `translateZ(0)`.
  3. **Floating layer**: title treatment and badges (rank, "New", live count, rating) at `translateZ(40–60px)`.
- **Pointer-reactive tilt:** Framer Motion `useMotionValue` + `useSpring` map pointer position to `rotateX` ±8° and `rotateY` ±12°; layers parallax by depth; spring back on leave.
- **Dynamic lighting/glare:** a radial highlight follows the pointer (`--gx/--gy`), plus a soft rim light on the edge facing the "light"; subtle shadow beneath that shifts opposite the tilt.
- **Hover/focus:** lift (`translateZ` + scale 1.06), reveal inline Play and Add, one-line reason ("Because you watched…"), progress bar for resume. Keyboard focus gets the same lift without tilt.
- **Touch devices:** no hover tilt; a gentle idle sway on the hero only; optional device-orientation tilt behind a user toggle (permission required on iOS). Tap opens detail.
- Variants: `card16x9`, `poster2x3`, `hero`, `top10` (with outlined rank numeral), `moment` (with live reaction meter).

### 5.2 Hero showcase (2D/3D stage)

- Full-bleed 3D stage: layered scene (sky, sun/orb, far hills, near hills, particles) with mouse/scroll parallax (`rotateX/Y` ±4–6°), a 3D-tilting featured poster or scene, and flat crisp 2D typography beside it: kicker badge, huge title, synopsis, live "watching now" count, metadata tags, **Play / More info / + My list / Watch together** buttons.
- Auto-rotates between 3 featured titles every ~10 s (pauses on hover, focus, scroll away, tab hidden, reduced motion); a picker of 3 thumbnails switches manually; scene colours cross-fade per film.
- Floating rising reaction emoji drawn from live circle activity (decorative, `aria-hidden`).

### 5.3 3D → 2D transitions

- Clicking a card or hero poster performs a **shared-element transition** (Framer Motion `layoutId`) from the 3D card into a 2D **detail modal** (Next.js intercepting route `@modal/(.)title/[id]`) over the current page; a direct load of `/title/[id]` renders the full page. Tilt flattens to 0° during the transition; background dims and blurs; close animates back into the card.
- Other transitions: page fade/slide via `AnimatePresence`; Top 10 coverflow item → detail; party ticket flip (3D) → party room; View Transitions API where supported.

### 5.4 Other 3D elements

- **Top 10 coverflow:** 3D carousel (rotateY, translateZ, depth dim), drag/swipe, arrow keys, buttons; outlined rank numerals (#1 red, #2 gold, rest ivory).
- **Landing cinema hall:** red velvet seat rows in perspective, flickering projector beam with dust, rising reactions (R3F version on capable devices, CSS version otherwise).
- **Hosting ticket:** 3D flip card showing party code front, controls back.
- **Glow orb:** breathing 3D orb with waveforms.
- **Feature cards:** tilt panels on landing and Glow results.

### 5.5 Performance rules for 3D (60 fps target)

- Animate only `transform` and `opacity`; no layout-affecting properties; `will-change` only while interacting.
- Pointer handlers throttled to `requestAnimationFrame`; springs over CSS transitions for tilt.
- Pause animations off-screen (IntersectionObserver) and when the tab is hidden.
- **R3F only when:** not reduced-motion, not Data Saver, `deviceMemory >= 4`, `hardwareConcurrency >= 4`, WebGL2 available. Otherwise CSS fallback with the same look. Lazy-load with `next/dynamic` (`ssr:false`), `frameloop="demand"` where possible, `dpr={[1, 1.5]}`, dispose geometries/materials on unmount, one canvas per page max.
- Hero and first row images are the LCP candidates: correct `sizes`, `priority` on the first hero image only, reserved dimensions (no CLS).
- `prefers-reduced-motion` and Data Saver: no tilt, no particles, no auto-rotate, no autoplay; transitions become fades.
- Lighthouse budgets (section 6) must still pass with 3D enabled on the mobile test profile.

### 5.6 Placeholder artwork (original, high resolution)

- Build a **procedural poster generator** (`/frontend/lib/art`) that produces original layered artwork per seed title as SVG (resolution-independent, crisp at any DPR): background scene (sky gradient, sun/orb, hills / city skyline / sea / neon variants), subject silhouette layer, title treatment layer, each in the title's palette.
- Export to AVIF/WebP at 1x/2x/3x at build time for `next/image`, plus the layered SVGs for `Poster3D`.
- Optionally allow royalty-free stock images **only** if the licence permits commercial use and the source/licence is recorded in `assets/CREDITS.md`. Never real film posters or stills.

---

## 6. Performance and reliability (enforced in CI)

| Metric | Target |
| --- | --- |
| Homepage usable, typical mobile connection | ≤ 2 s |
| LCP | ≤ 2.5 s at p75 (mobile throttled profile) |
| INP | ≤ 200 ms at p75 |
| CLS | ≤ 0.1 |
| Navigation feedback | immediate; transitions ≤ 1 s |
| Cached read APIs | p95 ≤ 200 ms |
| Initial JS (first route) | Target < 150 KB gzipped (R3F and player chunks excluded, lazy). `/home`: hard cap **160 KB** gzipped (owner decisions D-037, D-041; any increase must be justified in `docs/DECISIONS.md`). Routes measured by Lighthouse CI get a hard cap set from their measured size (owner decision D-056): `/title` **162 KB**, `/movies` **174 KB**, `/watch` **166 KB**. Every other route: interim hard cap 200 KB until the end of Increment 3; must be ≤ 150 KB before Phase B starts, or get a measured cap the same way |
| Video start | < 2 s on 3G-class profile at lowest rendition |
| Chat/comment delivery | < 300 ms |
| Animations | 60 fps on a mid-range Android test device |

How: SSR/streaming, code-split routes, AVIF/WebP at responsive sizes, hero + first row first then progressive loading, Redis caching with explicit invalidation, indexed queries, cursor pagination, no N+1, connection pooling, timeouts + retries on every network call, optimistic UI, network-aware Data Saver, skeletons, error boundaries per section.

**Data modes (user setting, also in player):** Auto (default) · Data Saver (240–360p, smaller art, no autoplay, minimal prefetch, motion and video bubbles off) · Standard (≤720p) · High Quality (≤1080p) · Best Available. Show estimated data per hour from actual rendition bitrates.

**Reliability:** no blank screens, no broken images (fallback art), graceful API failure, resume interrupted playback and uploads, idempotent payments/orders, health checks, Sentry, automated tests. Lighthouse CI + bundle-size check fail the build when budgets are exceeded.

**Devices:** affordable and high-end Android, iPhone, tablets, laptops, desktop monitors; layouts adapt rather than shrink.

---

## 7. Video encoding and delivery (built for low-bandwidth Africa)

1. **Adaptive HLS** ladder 240p, 360p, 480p, 720p, 1080p (4K only if source ≥2160p and flag allows); 4–6 s aligned segments; conservative ABR start on mobile.
2. **H.264 baseline for every device** (published first). **AV1 (SVT-AV1) second ladder** produced later on the low-priority queue; served only when `navigator.mediaCapabilities.decodingInfo()` reports smooth, power-efficient decode.
3. **Per-title capped CRF** (`-crf` + `-maxrate`/`-bufsize` per rung), optionally a quick complexity probe to choose CRF/caps; store the ladder per job.
4. **Automatic subtitles:** never scrape third-party subtitle files. After the H.264 ladder, generate original-language WebVTT via speech-to-text; **translate on demand** when a viewer picks a missing language (segment-by-segment, timings preserved), cache for everyone, "Preparing subtitles…" without blocking playback. CC menu priority: official > human-reviewed auto > auto, auto tracks labelled "Auto-generated". Admin/creator subtitle editor. Rate-limited, cost-capped, respects licence restrictions.
5. **Signed, short-lived playback URLs**; private buckets.
6. **Later, behind flags:** on-device AI super-resolution; P2P delivery via p2p-media-loader (**opt-in, Wi-Fi only by default**, licence-permitting).
7. `integrations/video` with in-house and managed (Mux / Cloudflare Stream) implementations.

---

## 8. Pages, features and flows (build all)

### 8.1 Public and onboarding
- **Splash:** orb over dark horizon with water reflection, wordmark animates in, "Watch it. Feel it. Together.", loading bar.
- **Landing page:** 3D cinema hall + projector beam, headline "Every film hits harder when you're not alone.", email capture + Get started, Continue with Google, "Browse without account", language picker (English, Yorùbá, Hausa, Igbo), feature cards (Movie Circles, Private watch parties, Groups and debates, Glow), final CTA, footer (Help, Privacy, Terms, For creators).
- **Scroll-driven marketing pages** (section 9).
- **Sign up / log in / verify email / forgot + reset password / Google OAuth.**
- **Onboarding:** pick genres, regions/countries, languages; data mode suggestion.
- **Who's watching?:** profiles (avatar, name), Kids profile, Add/Edit profile, "Continue as guest".

### 8.2 Guest mode (no account required)
Guests can: browse, search, open titles, watch trailers, use Glow/Movie SOS, read Movie Circles, **play free titles where the licence flag `guest_playback_allowed` is true**, keep a device-local watchlist and resume position.
Guests cannot: comment/react, use groups, review, access Premium, receive notifications, download, or **anything related to watch parties** (no joining, hosting, invites or codes). Soft sign-up prompts at moments of value, never a wall on arrival. **Guest → account merge** of watchlist, progress, preferences (lossless, idempotent).

### 8.3 Home
3D hero showcase (5.2) · invite banner when a party you're invited to starts soon (Accept invite) · Continue watching for {name} (progress, time left) · Live now (your parties) · Because you watched {title} · Top 10 in {country} today (3D coverflow) · Moments happening now (spoiler-free live scenes with reaction meter, jump into circle at timestamp) · "How do you want to feel tonight?" mood panel → Glow · curated rows (Nollywood spotlight; Korean, Japanese and Bollywood; Anime; New on Afterglow; admin-managed collections).

### 8.4 Browse
Movies / Series / Anime / Regions pages with filter chips and sort: type, genre, region/country, language, year, rating, duration, subtitle availability; infinite scroll with cursor pagination; empty state.

### 8.5 Search
Instant typo-tolerant search with autocomplete across titles, people, genres, moods; recent searches; popular searches; "including close matches"; empty state routes to Glow ("describe the film you remember").

### 8.6 Title detail (modal and full page)
Backdrop stage, title, badges (year, genre, length, age, languages, HD, CC + auto-translate), synopsis, Play/Resume, + My list, Watch party, Download (if rights allow), Share, Rate; trailer preview (muted autoplay only outside Data Saver, one at a time); **series:** season picker, episode list with thumbnails, runtime, progress; reaction heat bar ("where people gasped, laughed, cried", spoiler-free); cast and crew; reviews and ratings with spoiler flags; More like this; availability/rights note (region, downloads, clips).

### 8.7 Player
hls.js; play/pause, ±10 s, double-tap seek on mobile, seek bar with buffered track and thumbnail previews, time, volume, speed, fullscreen (mobile opens fullscreen landscape, minimise option), PiP, keyboard shortcuts, controls auto-hide after 3 s; gradient scrims top/bottom; **Skip intro / Skip recap** (markers per title/episode), next episode countdown; **CC menu** (available tracks, More languages → auto-translate with "Preparing…"), audio tracks; **Quality / data mode menu** (five modes with GB/h); resume position; network-drop recovery; **Movie Circle** button with live count; **Clip** button; **Food** button (when enabled); reactions.

### 8.8 Movie Circles
Every title has a public circle. Comments stamped with movie time (`movie_time_sec`) and shown only when the viewer reaches that scene (spoiler-safe window 0 → current position); "N comments later stay hidden"; live viewer count; floating reactions (batched); spoiler flag with tap-to-reveal; "After the credits" thread unlocks at ~90% watched or "I've finished"; top comments surface in busy scenes; tap a timestamp to jump; privacy modes **Private (default) / Anonymous / Public**; rate limits, slow mode, filters; chunked loading (5-minute windows); WebSocket channel `circle:{title_id}`.

### 8.9 Watch Parties (accounts only; private rooms)
**Access rule:** join only by **accepting an invite** (one tap) or entering a valid **party code**; no public parties, no browsing others' parties, no guests. Signed-out user opening an invite/code link → log in/sign up → returned to the party.

**Watch Parties hub (`/parties`):** header with **Start a party** (title, time now/scheduled, invite friends; code generated automatically) and **Join with code** (format `GLOW-XXXX-XXXX`, inline errors "Code not valid or expired"); tabs **Invites** (host, poster, time, countdown, Accept invite / Remind me / Decline, eligibility shown) · **Live now** (only parties you host/accepted/are invited to; progress, participant avatars, reaction pulse, Join) · **Upcoming** (countdown, Add to calendar, invite more) · **Hosting** (3D ticket: code with Copy / Share to WhatsApp (link pre-fills code) / Regenerate; controls: expiry, lock party, approve code joins, change time, transfer host, cancel) · **Past** (recap: attendees, top reactions, chat highlights, peak moment, Watch again together).

**Party room:** synced playback (`sync` events with position + server time, drift correction >0.5 s, host controls, optional shared control), each member plays from our CDN under their own authorization; Skip intro for everyone; **live text chat** (messages, floating reactions, replies, @mentions, typing indicator, host mute/remove, slow mode); **live voice/video bubbles** via WebRTC SFU (≤8–10 cameras, camera off by default, audio-only option, Data Saver disables video, host mute all, hide cameras); **food ordering** (any member orders individually without pausing; host or allowed members start a **group order** with a shared live cart, pay modes split / host pays all, status posted to chat, addresses private; hidden behind a feature flag until the provider is live); reconnect and resume; trivia/predictions later.

**Invites and notifications:** web push, in-app bell, Home card and email; reminders 10 min before and "Party is live"; invites expire when the party ends; who-can-invite-me setting; quiet hours.

**Code security:** random unguessable codes in the format `GLOW-XXXX-XXXX` (8 random characters from an unambiguous alphabet without 0/O/1/I/L), stored hashed/opaque, rate-limited with lockout, not enumerable, invalid after regenerate/end; per-participant entitlement/territory/age checks; joins audit-logged; host can remove anyone.

### 8.10 Community
Groups (private by invite link, public discoverable), roles owner/admin/member, create group, group chat over `group:{id}` channels, **movie cards** (poster, rating, Watch / Watch together), clips in chat, **spoiler tags**, **polls**, **debate threads** (hot take, Agree/Disagree sides, replies split by side, live vote bar), shared group watchlist, one-tap watch party for the group (members still need invite/code), follows, reviews/ratings, block/mute/report, moderation tools.

### 8.11 Glow (AI companion / Movie SOS)
Orb with waveforms and listening state (browser mic where permitted; text always available), greeting by profile name, mood chips (Thrilled, Moved to tears, Laughing, Scared, Mind-bent, Cosy), natural-language requests, remembered-film search, group match ("what can four of us watch tonight?"), three picks with "why this pick", constraints (length, language, with friends), cycling example hints. Recommends only real catalogue titles the user may watch; rate limits, cost caps, prompt-injection defences.

### 8.12 Clips and creator live
Clip up to 60 s (title must allow clips; no clips after 85% runtime), server-side cut from HLS segments, 9:16 export with watermark and deep link, share to Reels/TikTok/WhatsApp; reaction videos (camera over clip); live commentary where viewers watch in their own synced player (film never rebroadcast); creator profiles and submissions with review.

### 8.13 My list and Offline downloads
Watchlist grid with sort/filter. **Downloads page:** quality picker with size estimates, **Wi-Fi only** default, **Download at night** window, smart downloads (next episode in, watched out), queue, pause/resume, resume after network loss, storage meter, expiry countdowns, delete watched/all. PWA downloads only for titles whose rights allow non-DRM protection (AES-128 HLS in Cache Storage/IndexedDB, keys bound to account+device, expiring); DRM titles reserved for the future native Android app (Widevine offline). Accounts only.

### 8.14 Notifications
Bell panel (party invites with actions, new episodes on your list, replies/mentions), notification centre page, web push (PWA), email (section 10).

### 8.15 Profile and settings
Account (email, password, sessions, log out everywhere, delete account, export data), profiles management, **data mode**, autoplay, subtitles default language and style, notifications per category × channel (email / push / in-app), quiet hours (user timezone), privacy (circle mode, who can invite me, viewing history visibility), language, accessibility (reduced motion, larger captions), switch to guest view.

### 8.16 Studio (admin + creator dashboard)
Overview stats; catalogue list and metadata editor (titles, series, seasons, episodes, genres, people, credits, countries, languages, artwork, trailers, intro/recap markers); **upload wizard** (presigned multipart, resumable, checksum, size/type validation); **processing view** (upload → probe → H.264 ladder per-title → auto subtitles → AV1 ladder → ready; progress, retry, errors); subtitle editor; **rights editor** (owner, licence dates, territory allow/deny, age rating, tier, flags: downloads, clips, live commentary, guest playback, translation allowed); preview → review → publish/schedule; homepage collections editor (hero placements, rows, order, schedule); users and roles; moderation queue; audit log; system health. Creator view: submissions, status, analytics.

### 8.18 Afterglow on WhatsApp (AI concierge)
A WhatsApp number users can message to search, check availability and get things done in Afterglow. Built on the **WhatsApp Business Platform (Cloud API)** behind `integrations/whatsapp` (Meta business verification, webhook with signature verification, message templates for anything sent outside the 24-hour customer-service window, explicit user opt-in, STOP to opt out).

**Scope rule (platform policy):** the bot is a business assistant for Afterglow's own service only (catalogue search, availability, watchlist, downloads, watch parties, account help). It must **not** act as a general-purpose chatbot: off-topic requests get a short polite redirect to what it can do.

**Flows:**
- **Availability:** "Is *Avengers: Doomsday* available?" → search the catalogue with the same typo-tolerant search + Glow intent parsing → reply with a rich card (artwork, year, length, rating) and one of: *Available on Afterglow* (buttons: Watch now, Add to my list, Download) · *Coming soon* (Notify me) · *Not on Afterglow* (Notify me if it arrives; optionally "where to watch" only from licensed provider data). Never claim availability the catalogue does not confirm. Respect the user's territory and age.
- **"Give me the movie for download":** **never send video files over WhatsApp** (media limits are far below film size, and a sent file is unprotected and freely shareable, which breaks licences). Instead reply with a **secure, short-lived deep link** ("Tap to download in Afterglow") that opens the app/PWA Downloads flow for that title with the quality picker; only for linked, signed-in accounts and only if the title's rights allow downloads (otherwise offer Watch now). Links are single-user, expire (e.g. 15 min), are signed and audit-logged.
- **Account linking:** first use links the WhatsApp number to an Afterglow account via one-time code or magic link; unlinked users can search but get "Sign in to download / add to list".
- **Also:** "What should I watch tonight?" (Glow mood picks), "Continue where I stopped", add/remove watchlist, watch party invites with **Accept invite** button and party reminders (template messages, user opt-in), "Is the new episode of X out?", help/FAQ.
- Natural language in English and Nigerian Pidgin first (Yoruba, Hausa, Igbo later); interactive buttons and list messages instead of long text; rate limits; cost caps; abuse handling; conversation logs minimised and retained per privacy policy.

### 8.17 Monetization (P1, design for it)
Free / Premium entitlements (tiers TBD), Paystack/Flutterwave with server-side verification, signed idempotent webhooks, reconciliation; entitlement interface with a single "free" tier until decided.

---

## 9. Scroll-driven marketing experiences

Four marketing pages, each built around **one single continuous 8-second extreme-macro video journey** (no cuts) scrubbed by scroll (0–100% scroll = 0–8 s, reverses on scroll up), each ending in a conversion action.

| Route | Concept | Journey | Sells |
| --- | --- | --- | --- |
| `/` (marketing home) | Frame by Frame | Along a 35mm strip; frames: Lagos dusk, rainy Seoul, anime forest, Bollywood dance, Hollywood night; through a sprocket hole into red light → orb | Global catalogue |
| `/experience` | Into the Light | Projector filament → condenser glass → lens elements → beam; dust becomes stars → orb | Premium brand |
| `/together` | The Tear | Tear reflecting a screen → iris fibres → pupil opens into a hall lit by phone screens | Circles, parties, community |
| `/technology` | One Pixel | Fingertip on screen → RGB subpixels → data streams flicker then flow → emerge into a cinematic sunset city | Low-bandwidth streaming (users + investors) |

Implementation: image sequence (~120–160 WebP/AVIF frames, ~30–60 KB each) on a `<canvas>` or an all-intra MP4 (`ffmpeg -g 1`); frame 1 is the LCP image; progressive frame loading; Data Saver / slow network / reduced motion → ~12 stills with crossfades (≤1.5 MB); GSAP ScrollTrigger or CSS `animation-timeline`; real HTML copy; "Skip to sign up" link. Videos are generated externally from the prompts in `docs/MARKETING_VIDEO_PROMPTS.md` (copy the four prompts there); until supplied, use generated placeholder frames and say so. Note: the authenticated app lives under `/home`; the marketing home is `/` for signed-out visitors.

**Video prompts (copy these into `docs/MARKETING_VIDEO_PROMPTS.md`):**

- *Frame by Frame:* "Single continuous extreme macro tracking shot along a 35mm film strip, 8 seconds, no cuts. Sprocket holes pass like tunnel lights; each film frame holds a different glowing scene: Lagos skyline at dusk, rainy Seoul street at night, painted anime forest, colourful Bollywood dance, neon Hollywood boulevard. The strip curls and the camera passes through one sprocket hole into deep red light that resolves into a glowing red-to-gold sphere. Black, cinema red and champagne gold palette, photoreal macro, shallow depth of field, 24fps."
- *Into the Light:* "Single continuous extreme macro shot, 8 seconds, no cuts. Begins on a glowing tungsten projector filament, pulls back through dusty condenser glass with floating particles, flies forward through stacked lens elements with chromatic ring reflections, bursts into a cinema projector beam where dust becomes stars that gather into a glowing red-to-gold sphere. Black background, cinema red and champagne gold, anamorphic flares, photoreal, 24fps."
- *The Tear:* "Single continuous extreme macro shot, 8 seconds, no cuts. A single tear on a dark-skinned person's lower eyelash reflects a glowing cinema screen; the camera pushes into the reflection, transitions seamlessly into the iris with warm red and gold fibres like a canyon landscape, dives into the black pupil which opens into a dark cinema hall lit by hundreds of small glowing phone screens. Moody, cinema red and gold, photoreal, 24fps."
- *One Pixel:* "Single continuous extreme macro shot, 8 seconds, no cuts. A fingertip touches a smartphone screen; the camera dives into one pixel revealing glowing red, green and blue subpixel towers, flies between them as streams of red and gold light rush past, the streams briefly flicker then flow smoothly, and the camera emerges out of the phone screen into a warm cinematic sunset over a city. Dark, cinema red and gold, photoreal macro, 24fps."

---

## 10. Email and notification system

Provider behind `integrations/email`; branded HTML + text templates; deep links. **Watch parties:** invite (Accept invite button), reminder, party live, changed/cancelled. **Other:** new episodes/releases on watchlist, replies/mentions, weekly "Picked for you" (opt-in). **Account (always):** verify email, password reset, new-device sign-in. Per-category × channel preferences, one-click unsubscribe (List-Unsubscribe), quiet hours, batching, dedupe, retries via Celery, bounce/complaint handling, SPF/DKIM/DMARC, consent recorded. Registered users only.

---

## 11. Data model (core tables; extend as needed)

`users`, `sessions`, `oauth_accounts`, `profiles` (kids flag, age ceiling, language, data mode), `guest_sessions`, `roles`/`user_roles`, `titles` (type, status, age rating, synopsis, year, runtime, intro/recap markers), `seasons`, `episodes`, `genres`, `title_genres`, `people`, `credits`, `countries`, `languages`, `title_languages` (audio/subtitle), `artwork` (layers + sizes), `trailers`, `collections`, `collection_items`, `licences` (owner, dates, tier, flags), `licence_territories`, `media_assets`, `upload_sessions`, `processing_jobs` (stage, progress, ladder, error), `renditions` (codec, height, bitrate), `subtitle_tracks` (language, source official/auto/reviewed, status), `watch_progress`, `watch_history`, `watchlist_items`, `ratings`, `reviews`, `circle_comments` (title_id, episode_id, movie_time_sec, visibility, spoiler) indexed on `(title_id, movie_time_sec)`, `reactions`, `circle_settings`, `parties` (host, title, schedule, status, playback_state, locked, approve_code_joins), `party_codes` (hash, expires_at, revoked), `party_invites` (status), `party_members` (role), `party_messages`, `food_orders`, `food_order_items`, `groups`, `group_members`, `group_messages`, `polls`, `poll_votes`, `debates`, `debate_votes`, `follows`, `blocks`, `reports`, `clips`, `downloads` (device, licence expiry), `devices`, `notifications`, `notification_prefs`, `email_events`, `audit_logs`, `feature_flags`.

---

## 12. Repository layout

```
afterglow/
  backend/
    app/
      main.py
      core/            # config, db, redis, security, logging, errors, pagination, rate_limit
      modules/
        auth/ users/ profiles/ guests/ catalogue/ search/ collections/ series/
        media/ uploads/ video_processing/ subtitles/ licensing/ playback/
        circles/ reactions/ parties/ party_chat/ groups/ debates/ polls/
        reviews/ social/ notifications/ email/ glow/ clips/ downloads/
        food_ordering/ subscriptions/ payments/ admin/ moderation/ audit/
      integrations/    # storage, cdn, video, rtc, email, speech, translation, ai, payments, food_delivery
      workers/         # celery_app.py, tasks/
      realtime/        # websocket gateway, channels, presence
    alembic/  tests/  pyproject.toml  Dockerfile
  frontend/
    app/
      (marketing)/     # /, /experience, /together, /technology
      (auth)/          # login, signup, verify, reset, onboarding, profiles
      (app)/           # home, movies, series, anime, search, title/[id], watch/[id], parties, parties/[id], community, groups/[id], glow, mylist, offline, notifications, settings
      @modal/(.)title/[id]
      studio/          # admin + creator
    components/  ui/ 3d/ player/ circles/ parties/ community/ glow/
    lib/  api/ art/ hooks/ store/ pwa/
    mocks/           # MSW handlers + seed data (mirrors OpenAPI)
    public/  styles/tokens.css  manifest.webmanifest
  docker-compose.yml  .env.example
  docs/ ARCHITECTURE.md DECISIONS.md API.md RUNBOOK.md STATUS.md MARKETING_VIDEO_PROMPTS.md
  .github/workflows/ci.yml
```

---

## 13. Security and privacy

Argon2 hashing; httpOnly secure cookies + CSRF (or short-lived access + rotating refresh); strict CORS; Pydantic validation everywhere; parameterized queries only; upload type/size checks; private buckets; signed URLs; RBAC on every admin route; MFA for privileged roles; rate limits on auth, search, codes, chat, comments, AI, translation; audit logs for admin and financial actions; secrets from environment; dependency scanning in CI; CSP, HSTS and security headers; SSRF-safe outbound requests; viewing history private by default; data minimization; account deletion and export; WebSocket auth and per-channel authorization.

---

## 14. API conventions

REST under `/api/v1`, JSON, snake_case, ISO-8601 UTC. Cursor pagination `{items, next_cursor}`. Errors `{error:{code, message, request_id}}` with stable codes (e.g. `TITLE_NOT_AVAILABLE_IN_REGION`, `PARTY_CODE_INVALID`, `GUEST_NOT_ALLOWED`). `Idempotency-Key` on uploads complete, payments, orders, party join. OpenAPI generated; frontend client generated from it; MSW mocks implement the same contract. WebSocket messages `{type, channel, ...}` under 1 KB (`comment`, `reaction`, `sync`, `presence`, `chat`, `cart`).

---

## 15. Build plan (in order)

Each increment ends with tests passing, migrations applied, `docs/STATUS.md` updated and a report.

**Phase A: previewable frontend first**
1. **Foundation:** monorepo, Docker Compose, CI, pre-commit, FastAPI skeleton with health checks, Next.js app with tokens, fonts, Tailwind, Framer Motion, layout shells (desktop nav, mobile bottom nav), error boundaries, skeletons, PWA manifest + offline shell.
2. **Design system + 3D kit:** procedural art generator, `Poster3D` (all variants), hero stage, coverflow, orb (CSS + lazy R3F), cinema hall, ticket flip, shared-element modal transition, reduced-motion and Data Saver fallbacks; Storybook-free component gallery route `/dev/gallery` (dev only).
3. **All pages on MSW mock data:** every page and flow in section 8 (and marketing pages with placeholder frames), fully interactive with realistic seed data for ~40 original titles across regions. `pnpm dev` with `NEXT_PUBLIC_API_MODE=mock` must run the entire app with no backend.

**Phase B: real backend, swapping mocks for APIs module by module**
4. Auth, profiles, guest mode + merge, RBAC, rate limits.
5. Catalogue, search, collections, studio metadata editor.
6. Admin direct upload (presigned multipart).
7. Video processing: H.264 ladder, per-title CRF, thumbnails, auto subtitles, AV1 ladder; processing view.
8. Rights, playback authorization, signed URLs, real player, progress/resume, data modes, on-demand subtitle translation.
9. Movie Circles + reactions (realtime).
10. Watch parties: hub, invites, codes, room sync, chat, voice/video, notifications.
11. Community: groups, debates, polls, reviews, follows, moderation.
12. Notifications + email system + web push.
13. Glow AI companion.
14. Clips and creator submissions.
15. Offline downloads (PWA scope).
16. Food ordering (provider behind interface, feature-flagged).
17. Monetization (entitlements + payments).
17b. Afterglow on WhatsApp (concierge bot, account linking, availability cards, secure download deep links, party invites).
18. Marketing scroll pages with real video assets; hardening: load tests (k6), Lighthouse on real devices, security review, backups, runbook.

Acceptance for the MVP (end of step 8): an admin uploads a video, watches it process, sets rights and publishes; a user (and a guest, where allowed) finds it, plays it with adaptive quality and subtitles, and resumes it later, all within the performance budgets.

---

## 16. Testing and definition of done

Unit tests for rules (rights, entitlement, guest limits, spoiler window, party access, code validation, sync drift, cart totals); integration tests against real Postgres/Redis/MinIO; an allow test and a deny test for every authorization rule; Vitest/RTL for components (including `Poster3D` fallbacks); Playwright flows: guest browse → play free title; sign up → profile → home → search → title modal → play → resume; party: create → invite → accept → chat → group order; join with wrong and right code; studio upload → publish; k6 for read endpoints; Lighthouse CI on the mobile profile.

**Done means:** works end-to-end for its role; server-side validation and authorization; loading/empty/error/offline states; responsive phone → desktop; accessible (keyboard, focus, labels, captions, 44 px targets, contrast, reduced motion); tests for rules and failure paths; performance measured; docs and env updated; no unsupported claims.

---

## 17. Report format (after every increment)

```
## Increment N — <name>
Status: Implemented | Tested (how)
Files changed:
Behaviour added:
Migrations:
Tests run: <command> → <result>
Authorship check: git log shows HenryTech12 <fakorodehenry@gmail.com>, zero Claude trailers
Performance checked:
Config/env required:
Known limitations:
Decisions (also in docs/DECISIONS.md):
Next step:
```

---

## 18. Your first task

1. **Feature checklist:** before any code, output a concise checklist of every feature in sections 4–10 grouped by area (design system, 3D, public/onboarding, guest, home, browse, search, title, player, circles, parties, community, Glow, clips, downloads, notifications/email, WhatsApp concierge, settings, studio, monetization, marketing pages, video pipeline, performance, security). Mark anything you think is ambiguous.
2. Inspect the repository and environment; confirm Docker, Node 20+, pnpm, Python 3.12 and FFmpeg (give exact install commands for anything missing).
3. Give a short implementation audit (what exists, status per area, risks).
4. Start **Increment 1**, then stop after its report for review.

---

## 19. Open decisions (defaults until told otherwise)

| Decision | Default |
| --- | --- |
| Final brand name | "Afterglow" via config; rename in one place |
| First client | Responsive web + PWA; native Android app later (needed for DRM downloads) |
| Storage / CDN | MinIO locally; S3-compatible so R2 or S3 later |
| Metadata | Admin entry + original seed data; TMDB only after commercial licence decision |
| Launch market | Nigeria first (NGN, Africa/Lagos), global catalogue |
| Tiers / prices | Not decided; single "free" entitlement |
| Payments | Paystack/Flutterwave in P1 |
| AI, STT, MT providers | Behind interfaces; decide when building |
| Food delivery | Behind interface; Chowdeck to be verified; feature-flagged |
| Guests in parties | Never |
| Guest chat anywhere | No (read-only) |
| Offline downloads | PWA only for rights-permitted titles; DRM titles in native app later |
| WhatsApp bot | Afterglow-scoped concierge only; never sends video files, only secure expiring deep links |
