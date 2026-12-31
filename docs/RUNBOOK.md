# Runbook

## Prerequisites

Docker (with Compose v2), Node 20.9+ (22 recommended), pnpm 10 (`corepack enable`), Python 3.12, uv, FFmpeg (video workers; already in the API image).

## Run everything with Docker

```bash
cp .env.example .env
docker compose up --build          # api :8000, web :3000, mailpit :8025, minio console :9001
docker compose --profile rtc up    # also LiveKit (party voice/video)
```

`migrate` applies Alembic migrations before `api` starts; `minio-init` creates the private buckets (`python -m app.cli storage-buckets`). MinIO is built from source (`infra/minio`): the `minio/minio` image is no longer published (D-070). `sandbox-image` builds the media sandbox, and `worker-media` checks uploads in it through the host's Docker socket; on Linux set `DOCKER_GID` in `.env` to the socket's group (`getent group docker | cut -d: -f3`).

## Run without Docker (fast loop)

Start Postgres 16 and Redis 7 however you like, create databases `afterglow` and `afterglow_test` owned by `afterglow`/`afterglow`, then:

```bash
# backend
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --port 8000
uv run celery -A app.workers.celery_app:celery_app worker -Q email_security,email_party,default,notifications,email_bulk,media_check,video_h264,video_h264_hd,video_av1 -c 3
uv run celery -A app.workers.celery_app:celery_app beat
```

### Studio uploads and encoding on the real API (Increments 6 and 7)

Uploads need object storage, the media sandbox image and a worker on the `media_check` queue (D-070); encoding needs workers on `video_h264` and `video_av1` (D-071). The worker command above takes all three.

```bash
# MinIO, built from source (the minio/minio image is no longer published); Go 1.24+
CGO_ENABLED=0 GOBIN=$HOME/.local/bin go install github.com/minio/minio@v0.0.0-20260212201848-7aac2a2c5b7c
MINIO_UPDATE=off MINIO_ROOT_USER=afterglow MINIO_ROOT_PASSWORD=afterglow-dev-secret \
  MINIO_API_CORS_ALLOW_ORIGIN=http://localhost:3000 minio server ~/minio-data --address 127.0.0.1:9000
cd backend && uv run python -m app.cli storage-buckets
# the sandbox with faster-whisper tiny for speed (D-073; production default WHISPER_MODELS=small);
# add --network host if the build cannot reach huggingface.co through Docker's bridge
docker build -t afterglow-media-sandbox:3 --build-arg WHISPER_MODELS=tiny ../infra/sandbox
# STT_MODEL=tiny for the workers; the web app: NEXT_PUBLIC_API_LIVE_AREAS=auth,catalogue,uploads,subtitles,playback,onboarding
# the media edge players fetch from (D-075); same MEDIA_TOKEN_KEYS as the API (default: the dev key)
S3_ACCESS_KEY=afterglow S3_SECRET_KEY=afterglow-dev-secret EDGE_ORIGINS=http://localhost:3000 \
  node infra/media-edge/server.mjs                       # http://localhost:9100
# web build: NEXT_PUBLIC_MEDIA_URL=http://localhost:9100
```

Playback (D-075): publish an encoded title in Studio, then open `/watch/<slug>` signed in. Media requests go to `localhost:9100/m/<token>/titles/...`, never to the API. The edge's own tests: `cd infra/media-edge && EDGE_TEST_S3_ENDPOINT=http://127.0.0.1:9000 node --test edge.test.mjs`.

Producer onboarding (D-101 to D-104): add `onboarding` to `NEXT_PUBLIC_API_LIVE_AREAS`. Episode stills need the same pieces as uploads: MinIO, the sandbox image and a worker on `media_check` (task `stills.make`), plus the media edge, which serves them unsigned at `localhost:9100/a/art/<title>/<episode>/<hash>-<width>.webp` (immutable cache; nothing else is served under `/a/`). In production the Worker already answers every path on `media.<domain>`, so no new route is needed. To approve an application, sign in as an editor and open Studio → Applications. To replace the placeholder licence, follow the note at the top of `backend/app/modules/onboarding/agreement.py`.

Speech-to-text quality (D-074): `uv run python -m app.cli stt-eval-sample /tmp/stt-set` downloads 10 FLEURS clips per language (CC BY 4.0), then `uv run python -m app.cli stt-eval /tmp/stt-set` prints WER per language for each model in the image (`--json` for the numbers). For your own clips, write a `manifest.tsv` as described in `docs/STT_EVAL.md`.

The worker runs `docker run` for each file and each rendition, so it needs the Docker CLI and access to the daemon. The relay socket directory (`SANDBOX_SOCKET_DIR`) and the encode scratch directory (`SANDBOX_SCRATCH_DIR`) must be the same paths for the worker and the daemon.

Measure the encoder on a real file (nothing is written to the database; what it stores under `checks/` is deleted):

```bash
cd backend && uv run python -m app.cli encode-report ~/films/sample.mp4          # a table
cd backend && uv run python -m app.cli encode-report ~/films/sample.mp4 --json   # the numbers
```

# frontend (from the repo root)
pnpm install
pnpm dev                            # http://localhost:3000
```

### Accounts on the real API (Increment 4)

The web app can send only the accounts area to the API while everything else stays on the mock (D-065):

```bash
cd frontend
NEXT_PUBLIC_API_LIVE_AREAS=auth NEXT_PUBLIC_API_URL=http://localhost:8000 pnpm dev
```

The API must allow the web app's origin (`CORS_ORIGINS=http://localhost:3000`, the default). Email goes to Mailpit (http://localhost:8025) through the Celery worker. Without a worker, it waits in the queue. Sign-up needs that email: the account is made when its link is opened (D-066). The beat service runs `accounts.purge` hourly, which erases accounts whose 7-day deletion grace period has ended.

**The first admin.** Admins grant every other role in Studio, but the first one comes from the operator command (audit-logged; it signs the account out everywhere):

```bash
cd backend
uv run python -m app.cli grant-role you@example.com admin
```

On the next visit to `/studio` the admin signs in again and is asked to set up two-step sign-in with an authenticator app. Studio then shows ten backup codes once; each signs in once instead of the app, and "New backup codes" in Studio replaces them for a fresh authenticator code. Staff roles need a fresh check every `MFA_MAX_AGE_HOURS` (12).

**A staff member who lost the authenticator and every backup code** cannot get back into Studio, and staff cannot turn two-step sign-in off themselves. After confirming who they are out of band, reset it:

```bash
psql "$DATABASE_URL_PSQL" -c "UPDATE users SET mfa_secret_enc = NULL, mfa_pending_enc = NULL, mfa_last_counter = NULL WHERE email = 'them@example.com'"
psql "$DATABASE_URL_PSQL" -c "DELETE FROM mfa_backup_codes WHERE user_id = (SELECT id FROM users WHERE email = 'them@example.com')"
```

(`DATABASE_URL_PSQL` is the same database as `DATABASE_URL`, in `postgresql://` form.) Their next Studio visit sets two-step sign-in up again.

**The catalogue (D-067).** Migration 0004 adds reference data (genres, moods, countries, languages) everywhere. The 43 placeholder titles are a separate step, refused in production:

```bash
cd backend
uv run python -m app.cli seed-catalogue
cd ../frontend && NEXT_PUBLIC_API_LIVE_AREAS=auth,catalogue NEXT_PUBLIC_API_URL=http://localhost:8000 pnpm dev
```

- Film requests (D-092): the beat runs `requests.tick` every minute, marking linked requests that have become watchable for their requester as arrived and sending one notice and one email each (bulk queue). `python -m app.cli requests-tick` runs it once and prints `{"arrived": n}`. Demand is in Studio → Requests (editors and moderators); only counts and countries are shown, never who asked.
- The beat service runs `catalogue.tick` every minute; it publishes scheduled titles whose time has come and clears the cache. Viewers see them from their publish time even if beat is down.
- Territory: with `COUNTRY_HEADER` empty, everyone is in `DEFAULT_TERRITORY` (NG). In production behind Cloudflare set `COUNTRY_HEADER=cf-ipcountry`, and let only Cloudflare reach the API (firewall or Cloudflare Tunnel): otherwise anyone can claim any country.
- Cities on the producer dashboard (D-091): in Cloudflare, Rules → Settings → Managed Transforms → turn on "Add visitor location headers", then set `CITY_HEADER=cf-ipcity`. Same trust rule as the country header. Only aggregate counts are shown, and a city is named only once it has 5 views in the period.
- Server renders: set the same `RENDER_KEY` (`openssl rand -hex 32`) on the API and on the web server (Vercel: an environment variable, *not* `NEXT_PUBLIC_`). The web server then forwards each visitor's IP and `x-vercel-ip-country`. Without it, server-rendered pages use the web server's own country and every visitor shares the server's search rate limit. Rotate it by setting the new value on both at once.
- `RENDER_KEY` is required in staging and production. To rotate it without downtime:
  1. On the API, set `RENDER_KEY` to the new key and `RENDER_KEY_PREVIOUS` to the old one, and deploy.
  2. On the web server, set `RENDER_KEY` to the new key, and deploy.
  3. On the API, clear `RENDER_KEY_PREVIOUS`, and deploy.
- The render cache (D-069) needs `RENDER_KEY` on the web server. It clears itself with the catalogue (`cat:gen`) and at every licence start or end; to empty it by hand, redeploy the web app or `redis-cli INCR cat:gen`.
- Test accounts, for end-to-end tests and previews (refused in production, no email): `uv run python -m app.cli create-test-user ada@example.com --password films4ever1 --role admin --totp-secret JBSWY3DPEHPK3PXP`. That one is an admin with two-step sign-in on; the code comes from any authenticator app given that secret.
- The cache clears itself on every Studio change. To clear it by hand: `redis-cli INCR cat:gen`.
- Migration 0004 adds the library's foreign keys to `titles` as `NOT VALID`: library rows saved in Increment 4 hold ids from before the catalogue existed. New rows are checked at once. `seed-catalogue` deletes rows for unknown titles and validates both constraints. A database that gets its titles another way does the same by hand, off-peak: delete `watchlist_items` and `watch_progress` rows whose `title_id` is not in `titles`, then `ALTER TABLE watchlist_items VALIDATE CONSTRAINT fk_watchlist_items_title_id_titles;` and the same for `watch_progress`.
- Load test (needs [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/)): `k6 run --no-usage-report -e API=http://localhost:8000 -e RENDER_KEY=$RENDER_KEY -e RATE=60 -e DURATION=60s infra/k6/catalogue.js`. It fails if any endpoint's p95 is over 200 ms and writes `k6-catalogue-summary.md`.

The live-API end-to-end tests (also the CI job `e2e-live`) need the API, a Celery worker for email and Mailpit:

```bash
cd frontend
NEXT_PUBLIC_API_LIVE_AREAS=auth,catalogue,uploads NEXT_PUBLIC_API_URL=http://localhost:8000 pnpm build
export E2E_LIVE_API=http://localhost:8000 E2E_MAILPIT=http://localhost:8025 E2E_BACKEND_DIR=../backend
pnpm exec playwright test e2e/live-auth.spec.ts e2e/live-studio.spec.ts e2e/live-catalogue.spec.ts \
  e2e/live-uploads.spec.ts --grep-invert @solo
# Tests tagged @solo count the API's own calls, so they run alone:
pnpm exec playwright test e2e/live-catalogue.spec.ts --grep @solo --workers=1
```

The upload spec also needs MinIO with the buckets, the media sandbox image, a worker on the `media_check` queue, and FFmpeg (it makes its test video), as in "Studio uploads on the real API" above.

The API needs `seed-catalogue` run first. Accounts come from `create-test-user`; one test signs up for real. Repeated local runs add up failed sign-ins per IP (10 an hour, then a check): clear them with `redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del`. Set `RENDER_KEY` for the API and the test web server to exercise the render cache; `pnpm lighthouse:live` then measures the live build (report only).

The API needs `PUBLIC_WEB_URL` and `CORS_ORIGINS` set to the test server (`http://localhost:3100`), and the Studio test runs `grant-role` with the same `DATABASE_URL` as the API.

## Accounts and keys to create (deployments)

Nothing below is needed to run locally. Put the values in the deployment's secret store, never in the repository.

1. **SECRET_KEY** (signs CSRF tokens): `python -c "import secrets; print(secrets.token_urlsafe(48))"`.
2. **DATA_ENCRYPTION_KEY** (encrypts TOTP secrets and producers' bank account numbers): `python -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"`. Keep a copy: losing it means every staff member sets up two-step sign-in again and every producer adds their bank account again.
3. **Brevo** (email, D-063):
   1. Create a free account at brevo.com (300 emails a day).
   2. Senders, Domains & Dedicated IPs → Domains → Add a domain: enter the sending domain (e.g. `mail.<domain>`).
   3. Add the DNS records Brevo shows (the Brevo code TXT, the DKIM records and the DMARC TXT, e.g. `v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>`), then press Verify / Authenticate.
   4. Add the sender `no-reply@<that domain>`.
   5. SMTP & API → API Keys → Generate a new API key.
   6. Set `EMAIL_PROVIDER=brevo`, `BREVO_API_KEY=…`, `EMAIL_FROM_ADDRESS=no-reply@<that domain>`.
   7. Check the domain: `python -m app.cli email-domain-check mail.<domain>` (SPF with `include:spf.brevo.com`, the `brevo1._domainkey` and `brevo2._domainkey` CNAMEs, DMARC, the Brevo code). It explains each failure in plain words and exits 1 until all pass; DNS changes can take up to a day to show.
   8. **Bounce and complaint webhook** (D-142): make a token with `python -c "import secrets; print(secrets.token_urlsafe(32))"` and set it as `BREVO_WEBHOOK_TOKEN`. In Brevo: Transactional → Settings → Webhook → Add a new webhook. URL `https://<api domain>/api/v1/email/webhooks/brevo`; authentication **Bearer token** with that token; events: Hard bounce, Soft bounce, Blocked, Spam (complaint), Invalid email, Unsubscribed. Save, then use Brevo's test button: the API answers 200 (a wrong token answers 401).
   9. **One real test send** before launch: sign up with an address you can read in Gmail, ask a friend to invite you to a party, and in Gmail use "Show original" to check that `List-Unsubscribe` and `List-Unsubscribe-Post` are there and that Gmail shows its own Unsubscribe link. Brevo documents its `headers` field as "custom headers (not the standard headers)", so this is the only way to know they pass through (the footer's links work either way).
4. **Google sign-in** (optional):
   1. In console.cloud.google.com create a project, then open APIs & Services.
   2. OAuth consent screen: External; app name, support email; scopes `openid`, `email`, `profile`.
   3. Credentials → Create credentials → OAuth client ID → Web application.
   4. Authorised redirect URI: `https://api.<domain>/api/v1/auth/google/callback` (locally `http://localhost:8000/api/v1/auth/google/callback`).
   5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. **Domain layout:** serve the web app on `<domain>` and the API on `api.<domain>`. Set:
   - `PUBLIC_WEB_URL=https://<domain>`
   - `PUBLIC_API_URL=https://api.<domain>`
   - `CORS_ORIGINS=https://<domain>`
   - `SESSION_COOKIE_DOMAIN=<domain>`, so the web server sees the session cookie when it renders a page (staging uses the same domain with `SESSION_COOKIE_NAME=ag_staging_session`, D-097)
   - on the web build, `NEXT_PUBLIC_API_URL=https://api.<domain>`
6. **Cloudflare Turnstile** (the human check after repeated failed sign-ins, D-066). Required in staging and production; the API refuses to start there without it:
   1. In the Cloudflare dashboard open Turnstile → Add widget (the free plan is enough).
   2. Name it `Afterglow sign-in`; add the hostnames `<domain>` and any preview domain.
   3. Widget mode: Managed. Pre-clearance: off.
   4. Copy the site key into the web build as `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
   5. Copy the secret key into the API as `TURNSTILE_SECRET_KEY`.
   6. Check: on `/login`, fail three times with a test account; the Turnstile widget appears and the right password then signs in.
7. **Cloudflare R2** (storage, D-062, D-070), needed from Increment 6:
   1. In the Cloudflare dashboard open R2 Object Storage and subscribe (the free tier is 10 GB of storage a month, with no egress fees; a payment method is required).
   2. Create bucket → name `afterglow-uploads`, location Automatic, storage class Standard. Then create `afterglow-media` the same way. Leave Public access **off** on both (no r2.dev URL, no custom domain): the uploads bucket is only reached through signed URLs.
   3. Your account ID is shown on the R2 overview page. The S3 endpoint is `https://<account id>.r2.cloudflarestorage.com`.
   4. API token, scoped to the two buckets: R2 → Manage R2 API tokens → Create API token. Permission: **Object Read & Write**. Specify bucket(s): `afterglow-uploads` and `afterglow-media` only. TTL: forever, or a date you will rotate by. Client IP filtering: optional (the API servers' egress IPs). Create, then copy the **Access Key ID** and **Secret Access Key** (shown once).
   5. Set on the API and workers:
      - `S3_ENDPOINT_URL=https://<account id>.r2.cloudflarestorage.com`
      - `S3_PUBLIC_ENDPOINT_URL` empty (browsers reach the same endpoint)
      - `S3_REGION=auto`
      - `S3_ACCESS_KEY=<Access Key ID>`, `S3_SECRET_KEY=<Secret Access Key>`
      - `S3_BUCKET_UPLOADS=afterglow-uploads`, `S3_BUCKET_MEDIA=afterglow-media`
      - `STORAGE_CORS_ORIGINS=https://<domain>` (add a preview domain only if previews upload)
   6. CORS on the uploads bucket, only the exact web origin, `PUT` only, `ETag` exposed. From a machine with those variables set: `cd backend && uv run python -m app.cli storage-cors`. It prints the rule it applied. To set it in the dashboard instead (bucket → Settings → CORS Policy → Add CORS policy), paste:
      ```json
      [{"AllowedOrigins": ["https://<domain>"], "AllowedMethods": ["PUT"],
        "AllowedHeaders": ["content-type", "x-amz-checksum-sha256"],
        "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600}]
      ```
      The media bucket needs no CORS rule (playback is served through the CDN in Increment 8).
   7. Lifecycle rule on the uploads bucket (bucket → Settings → Object lifecycle rules → Add rule): name `abort-unfinished-uploads`, apply to all objects, action **Abort incomplete multipart uploads** after **7 days**. The hourly `uploads.expire` task does the same; this rule is the second line if the worker is down.
   8. Check, from a machine with the variables from step 5 set: `cd backend && uv run python -m app.cli storage-check`. It runs the multipart flow against R2 with real SHA-256 part checksums and prints one line per step: part accepted with its signed checksum; a tampered part refused; a part without its checksum refused; parts listed with their checksums; completion, with R2's composite checksum equal to the one the API computes; the object's size and checksum kept; a ranged read through a signed URL; an unsigned read refused (the bucket is private); the CORS preflight from `STORAGE_CORS_ORIGINS` and `ETag` readable; an aborted upload; the media bucket written, listed and read; clean-up. It exits 0 only if every step passes, and deletes everything it wrote (under `checks/`). Then, as an editor in Studio, upload a short MP4 to a draft title: in the browser's network panel the part `PUT`s go to `…r2.cloudflarestorage.com` and return 200 with an `ETag`, and the job moves through the H.264 ladder.
   9. Rotation: create a second token, set it, restart the API and workers, then delete the old token.
8. **Media workers** (D-070, D-071): hosts with Docker, the sandbox image built (`docker build -t afterglow-media-sandbox:3 infra/sandbox`; 2.45 GB with the default `WHISPER_MODELS=small`; the build needs huggingface.co once, and checks every model file's SHA-256 against `infra/sandbox/whisper-models.lock`), the Docker socket, and `SANDBOX_SOCKET_DIR` and `SANDBOX_SCRATCH_DIR` at the same paths for the worker and the daemon. These workers, each with `-c 1` for the encoders:
   - `worker-media`, queue `media_check` (quick probes; `-c 2`);
   - `worker-h264`, queue `video_h264`: posters, audio and H.264 up to 720p, which publish the title; `SANDBOX_ENCODE_CPUS` (2) per rendition and `SANDBOX_ENCODE_720P_CPUS` (4) for the 720p rung, so one job needs 5 slots of 2 CPUs and one of 4 here (14 CPUs to run them all at once). Set `-c` to about the host's CPUs divided by 2: a CPU limit is a ceiling, so a 720p rung sharing a smaller host is slower, not refused;
   - `worker-h264-hd`, queue `video_h264_hd`: the 1080p rung with `SANDBOX_ENCODE_HD_CPUS` (8), `-c 1` on an 8-CPU host or larger;
   - `worker-av1`, queue `video_av1`: low priority, `SANDBOX_ENCODE_CPUS` per rung; it can lag hours behind without harm.
   - `worker-subtitles`, queue `subtitles` (D-073): faster-whisper, `SANDBOX_STT_CPUS` (4) and `SANDBOX_STT_MEMORY_MB` (4096) per track, `-c 1` per 4 CPUs; `STT_MODEL` must be one of the sizes built into the image. `STT_AUTO_DRAFT_OFF` (default `yo,ha`, D-076) lists languages that get no auto draft; Studio asks for an upload for those. A change applies to new ingests only. About 48 minutes per 2-hour film with `small` on 4 CPUs; it runs beside the encode and never holds up publishing, but viewers get no auto subtitles until an editor approves the draft in Studio (Title → Subtitles). `subtitles.recover` (beat) re-queues tracks a lost worker left. A track that fails shows its reason in Studio, with Retry.
   The dispatch task (`video.encode`) is quick and runs on `default`. Give each encode slot its CPUs plus a little headroom, and `SANDBOX_ENCODE_MEMORY_MAX_MB` (default 4 GB) of memory. Hours to publishable and CPU-hours per film: `encode-report` (D-072). A warning `lock conflict 40P01, retrying` in a worker's log means two transactions met in the wrong order and one was run again (D-072); an occasional one is harmless, a steady stream or `giving up` is a bug to report. Scratch space: about the largest rendition of the longest film (the 1080p H.264 rung of a 3-hour film is under 7 GB at its cap). Run nothing else on these workers. No account or key is needed.
   Recovery: a worker that dies mid-encode loses nothing that was finished. Celery hands the task back when the worker process dies; if the whole machine is lost, `video.recover` (beat, every 5 minutes) queues again any job unchanged for 15 minutes with no worker holding it. A failed rendition shows in Studio with its error; "Retry processing" makes again only what failed.
9. **Media edge on Cloudflare** (playback, D-075), needed from Increment 8. Viewers fetch video from a Worker that checks each request's path token and reads the private R2 media bucket. The API never serves video.
   1. Token keys: generate a secret with `openssl rand -base64 48` and choose a key id, e.g. `k1`. The value is `k1:<secret>`. Set `MEDIA_TOKEN_KEYS=k1:<secret>` on the API and workers. The API refuses to start in staging and production with the dev key or a secret under 32 characters.
   2. A media hostname: in the Cloudflare dashboard, on the zone of `<domain>`, plan `media.<domain>`. The Worker route below serves it, so it needs no DNS record of its own beyond the zone being on Cloudflare: add a proxied `AAAA media 100::` record if the dashboard asks for one.
   3. From `infra/media-edge`: `cp wrangler.toml.example wrangler.toml`. Set `bucket_name = "afterglow-media"`, `EDGE_ORIGINS = "https://<domain>"` (comma-separate a preview origin if previews play video), and uncomment `routes = [{ pattern = "media.<domain>/*", zone_name = "<domain>" }]`.
   4. `npx wrangler login` (a browser opens; allow it), then `npx wrangler secret put MEDIA_TOKEN_KEYS` and paste the same `k1:<secret>` value, then `npx wrangler deploy`. Workers' free plan allows 100,000 requests a day. A film is a few hundred segment requests, so use the paid plan ($5 a month, 10 million requests) before real traffic.
   5. Set `MEDIA_PUBLIC_URL=https://media.<domain>` on the API, and `NEXT_PUBLIC_MEDIA_URL=https://media.<domain>` on the web build.
   6. Check: `curl -s -o /dev/null -w '%{http_code}\n' https://media.<domain>/m/x/titles/a/b/master.m3u8` prints `403` (a bad token is refused). Then play a published title: in the browser's network panel, playlists and segments come from `media.<domain>/m/…` with 200 or 206 answers, and a URL copied after 15 minutes (`PLAYBACK_TOKEN_SECONDS`) answers 403.
   7. Rotation without a cut: put the new pair first and keep the old one, `k2:<new>,k1:<old>`, on both the API and the Worker (`wrangler secret put`). Wait out a token's life (15 min; 8 h if iOS viewers use long tokens), then remove `k1` from both. If a secret leaks, remove it at once: viewers holding its tokens renew them within a heartbeat.
   8. Optional settings: `PLAYBACK_STREAM_LIMIT` (2) screens per account; `PLAYBACK_TOKEN_SECONDS` (900), `PLAYBACK_HEARTBEAT_SECONDS` (60) and `PLAYBACK_STALE_SECONDS` (180).
10. **Groq** (Glow's language model, D-087). Optional: without it Glow answers from the catalogue search (`LLM_PROVIDER=none`, the default).
   1. Sign up at console.groq.com, then API Keys → Create API Key. Copy the key (it starts `gsk_`; it is shown once).
   2. On the API only (never the web build, never `NEXT_PUBLIC_`), as secrets: `LLM_PROVIDER=groq` and `GROQ_API_KEY=<key>`. The API refuses to start in staging and production with `groq` and no key, or with `standin`.
   3. The API host must reach `api.groq.com` over HTTPS.
   4. Check the model name on console.groq.com → Models and set `GROQ_MODEL` if `llama-3.3-70b-versatile` is not offered. Check the free tier's request and token limits there too, and keep `GLOW_DAILY_LLM_CALLS` (5000) under the daily request limit.
   5. Check: `curl -s -X POST https://api.<domain>/api/v1/glow -H 'content-type: application/json' -d '{"text":"something funny"}'` answers with `"source":"model"`. `"catalogue"` means the model did not answer within `GLOW_LLM_TIMEOUT_MS` (1500 ms) or is unavailable: the log line `llm_unavailable` gives the reason, and for 30 s after a failure Glow uses the catalogue alone.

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

## Payments (Paystack, D-107 to D-113)

**Locally and in CI** the Paystack test stand-in plays Paystack: no account, no network, no money.

```bash
cd backend
PAYSTACK_SECRET_KEY=sk_test_local_standin .venv/bin/python -m app.integrations.payments.stub   # port 9200
# and for the API (and its Celery worker):
export PAYMENTS_PROVIDER=paystack PAYSTACK_SECRET_KEY=sk_test_local_standin \
  PAYSTACK_BASE_URL=http://localhost:9200 PAYMENTS_RETURN_URL=http://localhost:3000/billing/return VAT_RATE_PCT=7.5
```

The stand-in shows its own checkout page (Pay / Decline, channel choice), signs its webhooks with the same key, and settles refunds after a second. It refuses keys that aren't `sk_test_`. In mock mode (`NEXT_PUBLIC_API_MODE=mock`) the web app has its own preview checkout instead.

**Setting up Paystack (test mode first):**

1. Create an account at paystack.com (business: Nigeria, NGN). Leave the dashboard in **Test Mode** (toggle at the top).
2. Settings → API Keys & Webhooks: copy the **Test Secret Key** (`sk_test_…`) into the staging secret store as `PAYSTACK_SECRET_KEY`. Never commit it, and never put it in `NEXT_PUBLIC_*`. The public key isn't needed: checkout is Paystack's hosted page.
3. Same page, **Test Webhook URL**: `https://<staging api host>/api/v1/payments/paystack/webhook`. Callback URL: leave empty (each checkout sends its own).
4. Set `PAYMENTS_PROVIDER=paystack`, `PAYMENTS_RETURN_URL=https://<staging web host>/billing/return` and `VAT_RATE_PCT` (from the accountant). Prices are optional: `PREMIUM_MONTHLY_PRICE_NGN`, `PREMIUM_YEARLY_PRICE_NGN`, `PREMIERE_TICKET_DEFAULT_NGN` (VAT included), plus `BILLING_GRACE_DAYS` and `ADS_PREROLL_EVERY_MINUTES`. Run `deploy/check_env.py` to check them.
5. Allow Paystack's webhook IPs through any firewall in front of the API (listed in Paystack's webhook docs). The signature check is what actually protects the endpoint.

**Smoke run in test mode** (do this once with real test keys; this session could not reach Paystack):

1. Buy Premium monthly by card with Paystack's test card (from their "Test Payments" docs, successful card). You return to `/billing/return` with "Payment received"; Settings → Membership shows Premium; the receipt email arrives.
2. Buy one month by bank transfer and by USSD using Paystack's test flows; check that each shows its channel in Settings → Payments.
3. Use the test card that fails, then check that nothing was granted.
4. Cancel renewal in Settings. Paystack's dashboard shows the subscription as non-renewing.
5. Studio → Payments: refund one payment in part with "end access" off, then the rest with it on. The refunded status appears when Paystack's `refund.processed` webhook arrives.
6. In the dashboard, Settings → API Keys & Webhooks → webhook logs: every event shows 200.
7. If anything differs from what the API expects (`backend/app/integrations/payments/__init__.py`), the API logs it: `paystack_initialize_failed`, `paystack_verify_failed`, `webhook_confirm_failed` (with the event name), `payment_amount_mismatch`, `renewal_unknown_subscription`, `refund_failed`. Fix it before turning on live keys.

**Going live:** switch the dashboard to Live Mode once Paystack has approved the business. Put the `sk_live_` key in the **production** secret store only, and set the live webhook URL to the production API. Staging keeps test keys.

**Operations:**

- A payment the browser abandoned stays `pending`. If Paystack later confirms it (a slow transfer), the webhook completes it. `POST /billing/verify` from the return page does the same on demand.
- `billing.expire` (Celery beat, hourly) ends subscriptions past their period or grace. If beat stopped, run it once: `celery -A app.workers.celery_app:celery_app call billing.expire`.
- Refunds are audit-logged (`billing.refund_requested`). The ledger totals (gross, VAT, net, refunded) are what P3's revenue pool reads.
- House ads (Studio → Ads) run only with a converted picture. A stuck "Preparing picture…" means the `media_check` worker is down.

## Payouts (Paystack Transfers, D-114 to D-121)

Producers are paid monthly from the Paystack balance with Paystack Transfers. **Locally and in CI** the same stand-in as payments plays Paystack (bank list, account resolve, recipients, transfers, `transfer.*` webhooks): no account, no money. Account numbers ending in `0000` don't resolve. To settle a stand-in transfer by hand: `curl -X POST localhost:9200/_stub/transfers/<reference>/success` (or `failed`, `reversed`).

**Setting up Paystack Transfers (test mode first, after "Payments" above):**

1. Dashboard → Settings → Preferences (or "Transfers"): **enable Transfers** for the business. Paystack may ask for the business's verification documents first.
2. Same place: **turn off "Confirm transfers with OTP"** for API transfers. With OTP on, every transfer waits for a code sent to the business owner's phone, and the API can't finish it (it shows the transfer as "otp" and the payouts task keeps reading it back). Paystack sends a confirmation to the owner when this is changed.
3. **Keep the Paystack balance low, and fund it per run:** don't hold a large balance there. Just before approving each run, top up (Transfers → Top up) by the run's total payable, shown on the approve button, plus a small margin for Paystack's transfer fees. If the balance is short, Paystack refuses each transfer; it is retried, then returned to the producer's balance. Settle the rest of your takings to your bank account as usual (Settings → Payouts in Paystack).
4. **IP whitelisting:** if Paystack offers it on your account (Settings → API Keys & Webhooks, "Whitelisted IPs"), add the server's public outbound IP, so API calls with the secret key work only from the server. The server's outbound IP is the Hetzner server's IPv4 (Hetzner console → the server → Networking); if the API is later moved, update the list before switching over, or every Paystack call fails with 401.
5. **Webhook:** nothing new. The URL set under "Payments" (`/api/v1/payments/paystack/webhook`) also receives `transfer.success`, `transfer.failed` and `transfer.reversed`.
6. **Settings** (in the server's environment, checked by `deploy/check_env.py`):
   - `PAYOUT_WITHHOLDING_PCT`: **required** once `PAYMENTS_PROVIDER=paystack` in staging or production. The rate in percent withheld from each producer's monthly share; confirm it with the accountant. `0` means nothing is withheld. The API won't start without it.
   - Optional: `PAYOUT_RESERVE_PCT` (10), `PAYOUT_RESERVE_DAYS` (60), `PAYOUT_MINIMUM_NGN` (5000), `PAYOUT_ACCOUNT_HOLD_HOURS` (48), `PAYOUTS_TWO_PERSON` (false; true makes a second admin approve), and the fraud thresholds `FRAUD_MAX_HOURS_PER_DAY` (16), `FRAUD_MAX_VIEWS_PER_TITLE_DAY` (5), `FRAUD_MAX_ACCOUNTS_PER_NETWORK` (25).

**Test-mode run** (do this once with test keys; this session could not reach Paystack):

1. As a producer (creator role), Studio → Payouts → add a bank account with one of Paystack's test bank accounts. The name Paystack returns is shown before saving; the alert email arrives.
2. As an admin, Studio → Payouts → Monthly runs: prepare last month. Check the pool (Premium net of VAT and fees, ad revenue, refunds) and each producer's line; tick "I have reviewed" and approve.
3. Paystack dashboard → Transfers: one transfer per paid line, its reference `agpay-<YYYYMM>-<line>-1`. The webhook logs show `transfer.success` with 200, and the line shows "Paid".
4. Download the producer's statement (PDF and CSV) and the accountant export; the transfer reference is on both.
5. Anything unexpected is in the worker and API logs: `paystack_refused` (with Paystack's message), `payout_transfer_unanswered` (read back on the next tick), `payout_transfer_needs_otp` (step 2 was missed) and `payout_transfer_amount_mismatch` (Paystack reports a different amount: nothing is marked paid; look into it before the next run). Failures and returns are also in the audit log: `payouts.transfer_failed`, `payouts.transfer_retry_queued`, `payouts.transfer_returned_to_balance`.

**Each month:**

1. Record the month's sponsor revenue under **Ad revenue** (amount received, VAT included) before preparing.
2. Look at **Suspicious viewing** for the month: clear flags that are real viewing (with a note), add a manual flag, or block an account from payouts.
3. **Prepare** the run, review it (lines marked "name differs" mean the bank account's name doesn't match the licensor: ask the producer before approving). **Top up the Paystack balance by the total payable**, then **approve**. Discard and prepare again if anything changed. Months are paid in order.
4. Send the accountant the export (**Accountant export (CSV)**); it totals withholding per run for remittance.

**Operations:**

- `payouts.tick` (Celery beat, every 5 minutes) makes account changes active once their hold ends, releases reserves after 60 days, sends transfers left waiting and reads back any whose answer or webhook was lost. If beat stopped, run it once: `celery -A app.workers.celery_app:celery_app call payouts.tick`.
- A transfer is never sent twice: each line has one live transfer with a fixed reference, and a lost answer is read back by reference before any retry. After 3 failed attempts the amount goes back to the producer's balance for the next run, and they get an email.
- A producer who changes their bank account gets an email at once; payouts wait for the 48-hour hold. If they didn't make the change, cancel it from their account (they can, under Studio → Payouts) and rotate their password.

## Producer trust (D-122 to D-127)

**Set up the YouTube search (optional, free):**

1. Google Cloud console → create a project (for example "afterglow-monitor").
2. APIs & Services → Library → **YouTube Data API v3** → Enable.
3. APIs & Services → Credentials → Create credentials → **API key**. Edit it: under API restrictions choose "Restrict key" and pick only YouTube Data API v3. No application restriction is needed for a server key, but you can restrict it to the server's outbound IP.
4. The free quota is 10,000 units a day: a search costs 100 units and a lengths call 1 unit per 50 videos, so `YOUTUBE_DAILY_SEARCHES` (40 by default, 95 at most) uses about 4,000. The quota resets at midnight Pacific time.
5. GitHub → Settings → Environments → staging and production → add the secret `YOUTUBE_API_KEY`. Optionally the variable `YOUTUBE_OWN_CHANNEL_IDS` (our own channels, comma-separated `UC…` ids, so our trailers aren't listed) and `YOUTUBE_DAILY_SEARCHES`. Deploy.
6. Studio → Protection → YouTube suspects shows "Searching YouTube daily". As an admin, **Run now** once and check the worker log for `youtube_monitor_run` (with `searched` and `new_hits`; `youtube_quota_exceeded` or `youtube_search_failed` if something went wrong).

Also set `TAKEDOWN_CONTACT_NAME` and `TAKEDOWN_CONTACT_EMAIL` (the person and address that send notices), or the drafts keep placeholders. Have the lawyer review the notice drafts before the first one is sent.

**Trace a leaked recording:**

1. Find the faint code in the copy (8 letters and numbers, like `QX7M-RK42`; it moves around the edges, so check several moments).
2. Studio → Protection → Leak trace (admins): enter it. The session, device, network and account appear; the look-up is in the audit log.
3. If the account leaked it: **Block from premieres and suspend**, with a reason. Their sessions end at once and they are emailed. Refund their premiere tickets only if you decide to (Studio → Payments).
4. Open a takedown case for the copy itself (below).
5. The holder's email gives your reason and a link to appeal (valid 60 days, works once). Appeals land in Studio → Protection → **Appeals**. Read it, write a note for the holder, then **Overturn and lift** or **Uphold**. They are emailed your note, and the decision is in the audit log. You can still lift a restriction by hand from the account panel.

**Work a takedown case:**

1. Studio → Protection → Takedowns: open the case. Check the link yourself in a private window (Studio never opens it).
2. Not a copy: mark **Dismissed**. Otherwise **Reviewing**, then **Prepare the notice**, copy it, and send it where it says (the platform's form or address), signed in to the rights owner's or our own account.
3. Mark **Notice sent**. When the copy is gone, **Removed**; if the platform refuses, **Rejected** (and note why). The dates are kept for each case.
4. A removed copy that is reported again reopens by itself.

## Health

- Liveness: `GET /api/v1/health/live`
- Readiness: `GET /api/v1/health/ready` (503 when Postgres or Redis is down; `checks.worker` shows the Celery heartbeat)
- Logs: JSON on stdout; search by `request_id` (also returned to clients as `X-Request-ID`).

## Staging and production (D-097)

Setting up from nothing: [DEPLOY_CHECKLIST.md](DEPLOY_CHECKLIST.md). Where each part runs
and what it costs: [DEPLOYMENT.md](DEPLOYMENT.md). The server runs two Docker Compose
projects, `afterglow-staging` and `afterglow-production`, from `/srv/afterglow/repo`; their
env files are `/etc/afterglow/<env>.env` and `<env>.tunnel.env` (mode 600, written by each
deploy from the GitHub environment). Every command below runs as `deploy` on the server, in
`/srv/afterglow/repo`, with `dc() { docker compose -p afterglow-$1 -f deploy/compose.yml "${@:2}"; }`.

### Deploy

- **Staging:** automatic after CI passes on `main`.
- **Production:** Actions → Deploy → Run workflow → `production` (optionally a commit that
  passed CI on `main`) → approve. Or `gh workflow run deploy.yml -f environment=production`.
- Order: settings check → server (image build, `alembic upgrade head`, API, then workers) →
  media edge Worker → web app → `deploy/smoke.sh`. A failure stops at that step; the
  summary of the run says what to do.
- Migrations must work with the release before them (add a column, deploy, then remove the
  old one in a later release), because a rollback runs no migrations.
- Release history on the server: `cat /srv/afterglow/<env>/releases` (commit, time, and
  `rollback from=…` for rollbacks). The last five releases' images are kept.

### Roll back

`gh workflow run rollback.yml -f environment=production` (or Actions → Rollback). It puts
the API and workers on the release before the live one, the media edge Worker on its
previous version and the web app on its previous production deployment, then runs the
smoke test. Choose one part with `-f parts=api|web|media-edge`, or an older API release with
`-f release=<commit>` (one from the releases file).

- Running it twice does not bounce back to the bad release: a release rolled back from is
  skipped.
- Without GitHub, on the server: `deploy/rollback.sh production [commit]`; the web app with
  `npx vercel@69 rollback` and the Worker with `npx wrangler@4 rollback --name afterglow-media-edge-production`.
- Rollback never touches the database. If a release damaged data, restore a backup (below).
- `deploy/drill.sh` (CI runs it) proves the scripts on a local Docker: release, release,
  roll back, and refuse to roll back past the first release.

### Backups and restore (D-098)

The Backup workflow runs every night at 03:17 Lagos time. It dumps production (Neon's
direct address), restores the dump into an empty database and compares tables, migration and
accounts, encrypts it with age to your key and the drill key, uploads it to
`afterglow-backups/postgres/production/`, then downloads that stored copy, decrypts it with the
drill key and restores it again, row for row. Copies older than 30 days are deleted by the
bucket's lifecycle rule. Neon also keeps its own short history (its restore window depends on
the plan: hours on Free, days on paid plans): for "undo the last hour", Neon's own restore
(Branches → main → Restore) is faster.

**Restore a backup** (a real one, with your own key, about 10 minutes):
1. Neon → Databases → New database `restore_<date>` (on the `main` branch). A new database
   starts empty. Copy its direct connection string (pooling off).
2. On your laptop, with your backup key file (from your password manager):
   ```bash
   aws s3 cp --endpoint-url https://<account id>.r2.cloudflarestorage.com \
     s3://afterglow-backups/postgres/production/<file>.dump.age . && \
   aws s3 cp --endpoint-url https://<account id>.r2.cloudflarestorage.com \
     s3://afterglow-backups/postgres/production/<file>.dump.age.sha256 .
   deploy/backup/restore.sh <file>.dump.age 'postgresql://…/restore_<date>?sslmode=require' afterglow-backup.key
   ```
   It checks the checksum, refuses a non-empty target, and prints the migration and the
   number of accounts restored.
3. To make it live: point `DATABASE_URL` in GitHub production at the restored database (in
   the `postgresql+asyncpg://…?ssl=require` form), run Deploy for production, and check
   Studio → System health. Keep the old database until you are sure.
4. Once a quarter, do steps 1–2 into a throwaway database and drop it after: that is the
   restore test with your own key (the nightly one uses the drill key).

### Errors, logs and uptime (D-095)

- **Errors:** Sentry, projects `afterglow-api` (API, workers, beat) and `afterglow-web`
  (browser and server rendering). Each event carries the environment and the release (the
  commit); no cookies, request bodies or personal data are sent.
- **Logs:** JSON lines, one per request or task, with `request_id` (also sent to clients as
  `X-Request-ID`). On the server: `dc production logs -f --since 10m api` (or `worker`,
  `beat`, `worker-h264`, …), then filter, e.g. `| grep '"level":"error"'` or
  `| grep <request id>`. Docker keeps 5 × 20 MB per container.
- **Uptime:** UptimeRobot watches the web app and `/api/v1/health/ready` (keyword
  `"worker":"ok"`); Healthchecks.io expects the backup's heartbeat once a day.
- **Health by hand:** `deploy/smoke.sh https://<domain> https://api.<domain> https://media.<domain>`.

### SSH to the server (D-100)

The server accepts no connection from the internet. SSH listens on localhost only and
arrives through the `afterglow-ssh` tunnel, a `cloudflared` service on the server itself
(not in Docker, so no release can break it). A Cloudflare Access application in front of
`ssh.<domain>` admits the Deploy and Roll back workflows by their service token and you by
an emailed code. The deploy key is still needed after that. From your laptop: `ssh afterglow`
(checklist step 6).

- **Rotate the service token:** Zero Trust → Service Tokens → `github-deploy` → Refresh →
  put the new Client Secret in `SSH_ACCESS_CLIENT_SECRET` in both GitHub environments.
- **Locked out of the server** (the SSH tunnel is unhealthy, or sshd will not start): Hetzner
  → the server → **Console** opens a terminal in the browser. Log in as root with the
  emergency password (checklist step 5, item 6). Then `systemctl status cloudflared ssh` and
  `journalctl -u cloudflared -n 50`. If the root password is lost: Hetzner → Rescue → Reset
  root password. Rollbacks need SSH: until it is back, roll back the web and media edge
  only (`parts=web`, `parts=media-edge`).

### Rotate a key

Make the new key at the provider → set it in the GitHub environment (or Vercel) → run
Deploy for that environment → check → delete the old key at the provider. Exceptions:
`MEDIA_TOKEN_KEYS` (two keys side by side, Accounts and keys → 9.7) and
`DATA_ENCRYPTION_KEY` (changing it signs every staff member out of two-step sign-in: only if it leaked).

## Email, push and notifications (D-142 to D-146)

- **Queues.** Security email (`email_security`) first, then party email (`email_party`), then digests (`email_bulk`); the worker command above lists them in that order. The beat runs `email.digest` hourly (at :03), which sends each person's digest once their local `EMAIL_DIGEST_HOUR` (default 08:00) has passed outside quiet hours.
- **The daily cap** (`EMAIL_DAILY_CAP=300`, Brevo's free plan; the day is UTC, as Brevo counts it). Digests stop at 200 (cap − `EMAIL_SECURITY_RESERVE` 40 − `EMAIL_PARTY_RESERVE` 60), party email at 260; security email never stops. A warning is logged (`email_cap_near`) at `EMAIL_CAP_WARN_PERCENT` of the digest room. What is held goes the next day. See today's numbers in Studio → System health → **Email today**, or `python -m app.cli email-status`. If the level reads "party only" or "security only" most days, it is time for a paid Brevo plan: raise `EMAIL_DAILY_CAP` to match.
- **Suppressed addresses.** A bounce or complaint stops all email to that address (security email too). The person sees why in Settings and can restart it for a complaint, a block or soft bounces. A hard bounce can't be restarted; they need a new address (ask them to write in from Help; change it by hand). The list holds hashes, not addresses: the person's own Settings page is where to see whether theirs is stopped.
- **New-device email and "This wasn't me".** The button ends every session, forgets the account's devices and emails a password reset. It's audit-logged as `account.not_me`. If someone says they never pressed it, the audit log has the time and IP.
- **Web push keys** (D-145): `python -m app.cli vapid-keys` prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and a `VAPID_SUBJECT` line to fill in (`mailto:` an address you read). Set all three on the API and the worker. Without them, Settings says push isn't available. **Changing the keys ends every push subscription** (browsers must subscribe again), so keep them with the other keys and don't rotate them unless they leak.
- **Push hosts.** The API only posts to `PUSH_SERVICE_HOSTS` (FCM, Mozilla, Apple, Windows). If a browser's push service isn't on the list, its subscription is refused (`PUSH_SUBSCRIPTION_INVALID`); add the host only after checking it is a browser vendor's push service.
- **iPhone.** Web push works there only after "Add to Home Screen" (iOS 16.4 or later). Settings tells iPhone visitors so. Support answers: open Afterglow from the Home Screen icon, then turn push on in Settings.

## Food ordering with Chowdeck (D-129 to D-133)

Off by default. To turn it on, sandbox first:

1. **Publish the client document.** Deploy the API with `FOOD_ENABLED=true` on staging. Open `https://<api host>/api/v1/food/client.json` in a browser: it must load over HTTPS with no sign-in. Its URL is our client id (or set `CHOWDECK_CLIENT_ID` to wherever you host the same JSON).
2. **Ask Chowdeck to accept it.** Until they do, their sign-in page says "This app could not be verified". Email Chowdeck's developer team (via console.chowdeck.com) the client id URL, the redirect URI it lists (`https://<api host>/api/v1/food/oauth/callback`), and that we want sandbox access first. Never send them, or store, anyone's Chowdeck password: none is needed.
3. **Web flag.** In Vercel → the web project → Settings → Environment Variables, set `NEXT_PUBLIC_FOOD_ENABLED=true` for the staging (Preview) environment and redeploy the web app. Leave `CHOWDECK_MCP_URL` at the sandbox URL.
4. **Try it:** Settings → Connected apps → Link Chowdeck, sign in with a Chowdeck sandbox account, Allow. Then on a title, Hungry? → address → restaurant → menu → Review order → Place order.
5. **Check the tools.** The API log line `food_tools_listed` gives the tools Chowdeck offered. If a step says "Chowdeck doesn't offer this step right now", their names differ from what the role rules expect (D-129): send me the list.
6. **Simulate orders** in Chowdeck's sandbox order simulation console: move the order through its steps and check the pill in the player follows it (it checks every 20 seconds). Try a failed payment, too: the sheet must say it didn't go through.
7. **Production:** only after the sandbox works. Set `CHOWDECK_MCP_URL` to the production MCP URL Chowdeck gives you, and turn both flags on.

**Turn it off fast:** set `NEXT_PUBLIC_FOOD_ENABLED=false` and `FOOD_ENABLED=false`; links stay stored but nothing calls Chowdeck. Locally, `python -m app.integrations.chowdeck.stub` runs the stand-in on port 9400 (`CHOWDECK_MCP_URL=http://localhost:9400/mcp`).

## Production notes

- Do not expose `/metrics` publicly; restrict it to the scraper's network at the ingress.
- Set `ENVIRONMENT=production` (enables HSTS, hides `/api/v1/docs`), `CORS_ORIGINS`, `SENTRY_DSN`.
- Service worker updates: bump `VERSION` in `frontend/public/sw.js` when caching rules change; `/sw.js` is served `no-store`.
- Rename the product: set `BRAND_NAME` (API) and `NEXT_PUBLIC_BRAND_NAME` (web, build-time) and rebuild.
- Movie Circles realtime (D-077): the ingress must pass WebSocket upgrades on `/api/v1/ws` with an idle timeout above 30 s (the client pings and the server sends presence every 15 s). Every API process runs its own hub on the shared Redis, so scale API processes freely; sockets need no sticky sessions. `CORS_ORIGINS`/`PUBLIC_WEB_URL` also decide which origins may open sockets.
- Circle load test: create posters with `python -m app.cli create-test-user loadposter{0..19}@example.com --password …` (not in production), then `python infra/loadtest/circles_ws.py --api … --origin <web origin> --title <title id> --viewers 1000 --password …`. Run it from a machine other than the API's for production-like numbers. All 1,000 viewers are guests from one address, so start the API for the run with `REALTIME_GUEST_CONNECTIONS_PER_IP=2000` (the default of 10 refuses the rest with close code 4429), and put it back afterwards.
- Blocked words: moderators manage the list in Studio → Moderation → Blocked words (add, remove, test sample text). Words in `CIRCLE_BLOCKED_WORDS` and the built-in list are fixed there; change the env and restart to remove one. Changes reach every API process within a second through a Redis version key; the list is re-read at least every 5 minutes.
- A sample cut for a seeded title, outside staging and production: `python -m app.cli sample-cut <slug> <video file> --wait 600` stores the file as an operator upload and runs the normal pipeline (probe → H.264 ladder → publish). CI uses it for `/watch/okada-kings` in the live Lighthouse gate. For a series, name the episode: `--episode S1E2` (or its id); the cut becomes that episode's, and a series without `--episode` is refused (D-079).
- Watch parties (D-080): the beat must run (`celery beat`): every minute it sends reminders 10 minutes ahead and "party is live" notices, ends parties nobody is in or whose film ended more than `PARTY_END_GRACE_MINUTES` ago, and lapses their invites. Presence comes from party sockets, so the WebSocket ingress rules above apply. `PARTY_MAX_MEMBERS` (default 10) and `PARTY_VIDEO_SLOTS` (default 8) cap rooms and cameras.
- Party calls, local and CI (D-081): `docker run -d --name ag-livekit -p 7880:7880 -p 7881:7881 -p 7882:7882/udp livekit/livekit-server:v1.9.11 --dev --bind 0.0.0.0`, with `LIVEKIT_URL=ws://localhost:7880`, `LIVEKIT_API_URL=http://localhost:7880`, `LIVEKIT_API_KEY=devkey`, `LIVEKIT_API_SECRET=secret` (LiveKit's public dev pair: never outside development). `LIVEKIT_URL=` (empty) turns calls off; parties still sync and chat.
- Party calls in production, either way (costs in `docs/PARTY_CALL_COSTS.md`):
  - **LiveKit Cloud (the plan for now, D-085: the free Build plan, up to 100 people in calls at once):** sign up at cloud.livekit.io and create a project (Build is the default free plan; no card needed for it). Then Settings → Keys → create a key. Set `LIVEKIT_URL=wss://<project>.livekit.cloud`, `LIVEKIT_API_URL=https://<project>.livekit.cloud`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from that key, as secrets in the API's environment only (the browser gets per-person tokens, never the key). Watch concurrent participants and minutes on the project's dashboard; move to Ship ($50 a month) when calls come near 100 at once or the free minutes run out (see `docs/PARTY_CALL_COSTS.md`).
  - **Self-hosted:** run `livekit-server` with a config file (`keys:` with your own key and a random secret of 32+ characters, `rtc.tcp_port: 7881`, `rtc.port_range_start/end` for UDP, `rtc.use_external_ip: true`) behind TLS on a domain (for example `rtc.example.com`, with a certificate from the load balancer or Caddy). Open 443/tcp, 7881/tcp and the UDP range in the firewall. Turn on LiveKit's embedded TURN (`turn.enabled: true`, `turn.domain`, `turn.tls_port: 5349` and/or `turn.udp_port: 3478`) so people behind strict mobile and office networks can connect. Point `LIVEKIT_URL` at `wss://rtc.example.com` and `LIVEKIT_API_URL` at `https://rtc.example.com`.
  - Either way, never enable egress or recording: tokens do not grant it, and the app never starts one.
- Party load test (D-080, D-082): make the accounts with a loop over `python -m app.cli create-test-user loadparty$n@example.com --password …` for n = 0 to 299 (not in production), then run `python infra/loadtest/parties_ws.py --api … --origin <web origin> --title <a title every account may watch> --parties 50 --size 6 --password …`. Each virtual user sends its own `X-Forwarded-For`, which uvicorn honours only from trusted proxies, so run it on the API's machine or add the load machine to `--forwarded-allow-ips`. It exits non-zero on any cross-party leak or socket failure.
- Redis pool (D-082): each API process holds at most `REDIS_MAX_CONNECTIONS` (default 200) and queues callers up to `REDIS_POOL_TIMEOUT` seconds (default 5). Keep processes × `REDIS_MAX_CONNECTIONS` under the Redis plan's connection limit.
- Builds: `NEXT_PUBLIC_API_MODE` and `NEXT_PUBLIC_API_LIVE_AREAS` are inlined at build time (`next.config.ts` `env`), so changing either needs a rebuild; setting them only at run time has no effect.
- Producer dashboard demo (D-090), outside production: `python -m app.cli seed-demo-dashboard <email> --title okada-kings [--title …]` (or `--count 4` for the most popular published titles) gives that account's Studio → Dashboard 90 days of made-up figures, labelled "Demo figures" on the page. They live in their own tables, never in real viewing or payouts; run it again to replace them, or add `--clear` to remove them. The account needs a Studio role (creator for a producer's view).
- Scheduled episodes come out on the catalogue scheduler's tick, as scheduled titles do (`episode.published_on_schedule` in the audit log). To hold one back, set it to draft in Studio → Video; viewers stop at their next heartbeat.

## Preview deployments (a public URL for every push)

This is the mock-data preview project (D-033), separate from staging and production: its
builds carry the mock API on purpose and talk to no backend. Staging and production are
built by the Deploy workflow, never by Vercel's Git integration.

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
