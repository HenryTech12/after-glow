# Putting Afterglow online: your checklist

Do these steps in order. Each one says what to do, where any key goes, and how to check
that it worked. Do not skip a check: a missing setting found now takes a minute to fix,
the same setting found during a deploy takes an hour.

Where each part runs and what it costs: [DEPLOYMENT.md](DEPLOYMENT.md).

**Three rules for every key:**
1. A key goes in exactly one of three places: **GitHub** (the `staging` or `production`
   environment), **Vercel** (the project's settings), or the **media edge Worker**
   (`wrangler secret put`). Never in a file in the repository, a chat or an email.
2. Staging and production get **different** keys, except where a step says otherwise.
3. Keep a copy of every key in a password manager (Bitwarden, 1Password). The two backup
   keys in step 15 also need a copy on paper.

`<domain>` below means your domain, e.g. `afterglow.film`.

You need: a laptop with a terminal, `git` and Node 22 (for `npx`); a payment card
(Cloudflare, Hetzner and later Vercel Pro ask for one); and your phone (for two-step
sign-in on each account). Turn on two-step sign-in on **every** account you create below.

---

## 1. The domain (Cloudflare)

1. Create a Cloudflare account at dash.cloudflare.com.
2. Domain Registration → Register Domains → search for your name → buy it (Cloudflare sells
   at cost, about $10.50 a year for `.com`). If you already own a domain elsewhere: Add a site
   → enter it → Free plan → change the nameservers at your registrar to the two Cloudflare
   shows.
3. On the domain → SSL/TLS → Overview: set **Full (strict)**. Edge Certificates: turn on
   **Always Use HTTPS**.
4. Rules → Settings → Managed Transforms: turn on **Add visitor location headers**. The
   API uses these to know a viewer's country and city.

**Check:** the domain's Overview page says **Active**. On your laptop, `dig NS <domain> +short`
prints two `….ns.cloudflare.com` names.

## 2. GitHub environments

1. Repository → Settings → Environments → New environment → `staging`. Deployment
   branches: **Selected branches** → add `main`.
2. New environment → `production`. Tick **Required reviewers** and add yourself. Same
   deployment branch rule (`main`).

**Check:** Settings → Environments lists both, and `production` shows "1 required reviewer".

From now on, "**GitHub staging**" means: Settings → Environments → staging → Add
environment secret (for a secret) or Add environment variable (for a plain setting).
The tables in step 17 list each name and say which kind it is.

## 3. Generate the app's own keys

On your laptop, run each command **twice**, once for staging and once for production, and
save each result in your password manager under its name:

| Name | Command |
| --- | --- |
| `SECRET_KEY` | `python3 -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `DATA_ENCRYPTION_KEY` | `python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"` |
| `RENDER_KEY` | `python3 -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `MEDIA_TOKEN_KEYS` | `python3 -c "import secrets; print('k1:' + secrets.token_urlsafe(48))"` |

**Check:** you have eight values, and none of the four production ones matches its staging one.
Losing `DATA_ENCRYPTION_KEY` means every staff member sets up two-step sign-in again, so
keep it safe.

## 4. Database (Neon)

1. Sign up at neon.tech (Free plan for the demo).
2. Create project → name `afterglow`, Postgres 16, region **AWS Europe (Frankfurt)**, the
   closest to Lagos.
3. Branches → Create branch → name `staging`, from `main`.
4. On each branch, Dashboard → Connect → **turn pooling off** (the address must not contain
   `-pooler`) → copy the connection string. It looks like
   `postgresql://user:password@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
5. Write each one in two forms:
   - for the API (`DATABASE_URL`): change `postgresql://` to `postgresql+asyncpg://` and
     `sslmode=require` to `ssl=require`;
   - for backups (`BACKUP_DATABASE_URL`, production only): exactly as copied.

**Where:** `DATABASE_URL` → GitHub staging (from the staging branch) and GitHub production
(from main), as secrets. `BACKUP_DATABASE_URL` → GitHub production secret.

**Check:** `psql '<the address as copied>' -c 'select 1'` prints `1`, for each branch. (No
psql? Neon's SQL Editor runs `select 1` too.)

## 5. The server (Hetzner)

1. Sign up at hetzner.com/cloud → create a project `afterglow`.
2. On your laptop make the deploy key: `ssh-keygen -t ed25519 -f ~/.ssh/afterglow_deploy -N ""`.
3. Servers → Add server: location **Falkenstein** or **Nuremberg**, image **Ubuntu 24.04**,
   type **CX33** (demo) or **CX43** (launch), IPv4 on, SSH key: paste
   `~/.ssh/afterglow_deploy.pub`. Name it `afterglow-1`.
4. Firewalls → Create firewall `afterglow`: one inbound rule, **TCP 22 from your own IP
   only** (search "what is my IP"; enter it as `<your IP>/32`). Apply it to the server. This
   rule is temporary: step 6 closes it, after which nothing on the internet can reach the
   server directly. The website, API and SSH all arrive through Cloudflare Tunnels.
5. Log in once (`ssh -i ~/.ssh/afterglow_deploy root@<server IP>`) and run:
   ```bash
   curl -fsSL https://get.docker.com | sh
   adduser --disabled-password --gecos "" deploy && usermod -aG docker deploy
   install -d -o deploy -g deploy /srv/afterglow && install -d -m 700 -o deploy -g deploy /etc/afterglow
   install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
   cp /root/.ssh/authorized_keys /home/deploy/.ssh/ && chown deploy:deploy /home/deploy/.ssh/authorized_keys
   sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config && systemctl restart ssh
   apt-get install -y unattended-upgrades
   su - deploy -c "git clone https://github.com/HenryTech12/after-glow.git /srv/afterglow/repo"
   ```
   If the repository is private, add a read-only **deploy key** first: on the server
   `su - deploy -c 'ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519'`, paste the `.pub` into
   GitHub → Settings → Deploy keys → Add (no write access), and clone with
   `git@github.com:HenryTech12/after-glow.git`.
6. Set a root password for emergencies (`passwd root`, store it in your password manager).
   SSH never accepts it; it only works in Hetzner's web **Console**, your way in if the SSH
   tunnel ever breaks (RUNBOOK, "Locked out of the server").

**Check:** `ssh -i ~/.ssh/afterglow_deploy deploy@<server IP> 'docker ps && ls /srv/afterglow/repo'`
prints an empty container list and the repository's files. `ssh root@<server IP>` is refused.

## 6. Tunnels: the API's address and SSH (Cloudflare Tunnel and Access)

Three tunnels. Two carry the API, one per environment, and run inside each environment's
containers. The third carries SSH and runs on the server itself, outside Docker, so a bad
release can never cut off the way in that a rollback needs.

**The API tunnels**
1. Cloudflare dashboard → Zero Trust (pick the Free plan if asked) → Networks → Tunnels →
   Create a tunnel → **Cloudflared** → name `afterglow-production` → Save.
2. On the install page, copy only the token (the long text after `--token`). Do not run
   the install commands: the server runs this cloudflared in Docker.
3. Public Hostnames → Add: subdomain `api`, domain `<domain>`, service **HTTP**, URL
   `api:8000` → Save.
4. Do the same for a tunnel `afterglow-staging` with subdomain `api-staging`, URL `api:8000`.

**The SSH tunnel**

5. Create a third tunnel, `afterglow-ssh`. This time the install page's commands are right:
   pick **Debian**, **64-bit**, and run them on the server as root (they add Cloudflare's
   package source, install `cloudflared` and start it as a service with the token). Then
   Public Hostnames → Add: subdomain `ssh`, domain `<domain>`, service **SSH**, URL
   `localhost:22` → Save.
6. Zero Trust → Access controls → Service credentials → **Service Tokens** → Create
   `github-deploy`, duration **Non-expiring**. Copy the **Client ID** and **Client Secret**
   (the secret is shown once).
7. Zero Trust → Settings → Authentication → Login methods: keep **One-time PIN** on (Access
   emails you a code to log in).
8. Zero Trust → Access controls → Applications → Add → **Self-hosted**: name `afterglow-ssh`,
   public hostname `ssh.<domain>`. Add two policies:
   - `deploy`: Action **Service Auth**, Include → Service Token → `github-deploy`.
   - `owner`: Action **Allow**, Include → Emails → your own email address.
   Save. Anything else that asks for `ssh.<domain>` is refused before it reaches the server.
9. On your laptop install cloudflared (macOS: `brew install cloudflared`; Windows:
   `winget install --id Cloudflare.cloudflared`) and add to `~/.ssh/config`:
   ```
   Host afterglow
     HostName ssh.<domain>
     User deploy
     IdentityFile ~/.ssh/afterglow_deploy
     ProxyCommand cloudflared access ssh --hostname %h
   ```
   `ssh afterglow` now opens a browser once to email you a code, then connects.
10. With that working, close the direct way in. On the server, as root:
    ```bash
    printf 'ListenAddress 127.0.0.1\nListenAddress ::1\n' >/etc/ssh/sshd_config.d/10-tunnel-only.conf
    systemctl restart ssh
    ```
    Then in Hetzner → Firewalls → `afterglow`, **delete the inbound rule**. The firewall now
    allows nothing in; leave it applied.
11. Copy the server's host key line for GitHub (on the server):
    `awk '{print "ssh.<domain>", $1, $2}' /etc/ssh/ssh_host_ed25519_key.pub`

**Where (both GitHub environments; staging and production share this server):**
- `SSH_HOST` (variable): `ssh.<domain>`
- `SSH_USER` (variable): `deploy`
- `SSH_KNOWN_HOSTS` (variable): the line from item 11
- `SSH_PRIVATE_KEY` (secret): the whole content of `~/.ssh/afterglow_deploy`
- `SSH_ACCESS_CLIENT_ID` and `SSH_ACCESS_CLIENT_SECRET` (secrets): the service token from item 6
- Each API tunnel's token → `TUNNEL_TOKEN`, a secret in its own GitHub environment
  (`afterglow-ssh`'s token is used only on the server, in item 5; it goes nowhere else)

**Check:**
- `ssh afterglow 'docker ps'` works from your laptop.
- `ssh -i ~/.ssh/afterglow_deploy deploy@<server IP>` now **times out** (the port is closed).
- `afterglow-ssh` shows **Healthy** in Zero Trust → Networks → Tunnels; the two API tunnels
  show "Inactive" until the first deploy (step 18).
- The first Deploy run (step 18) passes its "Check the connection" step.

## 7. Storage (Cloudflare R2)

1. Cloudflare → R2 Object Storage → subscribe (free up to 10 GB; a card is required).
2. Create five buckets, all **private** (no public access, no r2.dev URL):
   `afterglow-media`, `afterglow-uploads`, `afterglow-staging-media`,
   `afterglow-staging-uploads`, `afterglow-backups`.
3. Note your **Account ID** from the R2 overview page. The S3 endpoint is
   `https://<account id>.r2.cloudflarestorage.com`.
4. Manage R2 API tokens → Create API token, three times, each **Object Read & Write**,
   limited to the buckets named:
   - `afterglow-production`: `afterglow-media`, `afterglow-uploads`
   - `afterglow-staging`: `afterglow-staging-media`, `afterglow-staging-uploads`
   - `afterglow-backups`: `afterglow-backups`
   Copy each **Access Key ID** and **Secret Access Key** (shown once).
5. On `afterglow-uploads` and `afterglow-staging-uploads` → Settings:
   - **CORS policy** (production; for staging use `https://staging.<domain>`):
     ```json
     [{"AllowedOrigins": ["https://<domain>"], "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["content-type", "x-amz-checksum-sha256"],
       "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600}]
     ```
   - **Object lifecycle rule**: Abort incomplete multipart uploads after 7 days.
6. On `afterglow-backups` → Settings → Object lifecycle rules → Add rule: delete objects
   **30 days** after upload.

**Where:**
- GitHub production: `S3_ACCESS_KEY` and `S3_SECRET_KEY` (secrets) from the production token;
  `S3_BUCKET_MEDIA=afterglow-media` and `S3_BUCKET_UPLOADS=afterglow-uploads` (variables).
- GitHub staging: the staging token's keys, `S3_BUCKET_MEDIA=afterglow-staging-media`,
  `S3_BUCKET_UPLOADS=afterglow-staging-uploads`.
- Both: `S3_ENDPOINT_URL` and `S3_PUBLIC_ENDPOINT_URL` = the endpoint; `S3_REGION=auto`.
- GitHub production only: `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY` (secrets) from
  the backups token; `BACKUP_S3_ENDPOINT_URL` = the endpoint; `BACKUP_BUCKET=afterglow-backups`.
- Vercel (step 16): `UPLOAD_ORIGIN` = the endpoint.

**Check:** after the first deploy (step 18), step 18's storage check passes.

## 8. Video delivery (the media edge Worker)

1. Cloudflare → Workers & Pages → choose the **Paid plan ($5)** before real viewers (the free
   plan's 100,000 requests a day is enough for the demo).
2. My Profile → API Tokens → Create Token → template **Edit Cloudflare Workers** → limit it
   to your account and your zone → Create. Copy the token.
3. Put the token keys into each Worker (run from the repository, on your laptop):
   ```bash
   cd infra/media-edge
   npx wrangler login
   npx wrangler secret put MEDIA_TOKEN_KEYS --name afterglow-media-edge-production   # paste production's k1:… value
   npx wrangler secret put MEDIA_TOKEN_KEYS --name afterglow-media-edge-staging      # paste staging's
   ```
   If wrangler asks to create the Worker, answer yes.

**Where (both GitHub environments):** `CLOUDFLARE_API_TOKEN` (secret), `CLOUDFLARE_ACCOUNT_ID`
(variable), `MEDIA_ZONE=<domain>` (variable), `MEDIA_TOKEN_KEYS` (secret, the same value as
that environment's Worker). Production: `MEDIA_URL` and `MEDIA_PUBLIC_URL` =
`https://media.<domain>`. Staging: `https://media-staging.<domain>`.

**Check:** Workers & Pages lists both Workers, each with a `MEDIA_TOKEN_KEYS` secret
(Settings → Variables and Secrets).

## 9. Party calls (LiveKit Cloud)

1. Sign up at cloud.livekit.io → create project `afterglow-production` (Build plan, free).
   Then another, `afterglow-staging`.
2. In each: Settings → Keys → Create key. Copy the API key and secret. The project URL looks
   like `wss://afterglow-production-abc123.livekit.cloud`.

**Where (each project into its own environment):**
- GitHub: `LIVEKIT_URL` = the `wss://…` URL, `LIVEKIT_API_URL` = the same with `https://`
  (variables); `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (secrets).
- Vercel: `LIVEKIT_ORIGIN` = the `wss://…` URL.

**Check:** after step 18, two signed-in people in a staging party can turn on their
cameras and see each other.

## 10. Email (Brevo)

1. Sign up at brevo.com (Free: 300 emails a day).
2. Senders, Domains & Dedicated IPs → Domains → Add a domain → `<domain>`. Brevo shows DNS
   records (a Brevo code, DKIM and DMARC). If Brevo offers to add them to Cloudflare for
   you, accept. Otherwise add each one in Cloudflare → DNS → Records, **DNS only** (grey
   cloud). Then press **Authenticate**.
3. Senders → Add a sender: `no-reply@<domain>`.
4. SMTP & API → API Keys → Generate, twice: `afterglow-production` and `afterglow-staging`.

**Where:** `BREVO_API_KEY` (secret) in each GitHub environment. In both: `EMAIL_PROVIDER=brevo`,
`EMAIL_FROM_ADDRESS=no-reply@<domain>`.

**Check:** the domain shows **Authenticated** in Brevo, with DKIM and DMARC ticked.
After step 18, signing up on staging sends the code email within a minute, and Gmail →
Show original says `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`.

5. **Bounce and complaint webhook** (D-142), once per environment: make a token with
   `python -c "import secrets; print(secrets.token_urlsafe(32))"`. In Brevo → Transactional →
   Settings → Webhook → Add a new webhook: URL `https://api.<domain>/api/v1/email/webhooks/brevo`
   (staging: `https://api.staging.<domain>/…`), authentication **Bearer token** with that token,
   events Hard bounce, Soft bounce, Blocked, Spam, Invalid email, Unsubscribed.
6. **Web push keys** (D-145), once per environment: `cd backend && uv run python -m app.cli
   vapid-keys`. Keep them: changing them later ends everyone's push subscriptions.

**Where:** `BREVO_WEBHOOK_TOKEN` (secret, required) and `VAPID_PRIVATE_KEY` (secret) in each
GitHub environment; `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` (`mailto:` an address you read) as
variables. Without the three VAPID values push stays off and Settings says so.

**Check:** `uv run python -m app.cli email-domain-check <domain>` marks every line OK. Brevo's webhook
test button gets 200 (a wrong token gets 401). Then do the one real test send in the RUNBOOK
(Brevo → step 9) to see that Gmail shows its own Unsubscribe link.

## 11. The human check (Cloudflare Turnstile)

1. Cloudflare → Turnstile → Add widget → name `Afterglow sign-in`, hostnames `<domain>` and
   `staging.<domain>`, mode **Managed**, pre-clearance off.
2. Copy the site key and the secret key.

**Where:** the secret key → `TURNSTILE_SECRET_KEY` (secret) in both GitHub environments.
The site key → `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in both Vercel projects.

**Check:** after step 18, three wrong passwords on staging `/login` show the Turnstile box,
and the right password then signs in.

## 12. Error tracking (Sentry)

1. Sign up at sentry.io (Developer plan, free). Create two projects: **Next.js**
   `afterglow-web` and **Python/FastAPI** `afterglow-api`. Staging and production share
   them: Sentry labels each error with its environment.
2. Each project → Settings → Client Keys (DSN) → copy the DSN.
3. Settings → Alerts: keep "Alert on every new issue", sent to your email.

**Where:** the API's DSN → `SENTRY_DSN` (secret) in both GitHub environments. The web DSN →
`NEXT_PUBLIC_SENTRY_DSN` in both Vercel projects. It is public by design.

**Check:** after step 18, Sentry → afterglow-api → Issues shows no startup errors. Sentry
needs no test event: the first real error appears there within a minute, with its
environment (`staging` or `production`) and the release (the commit) attached.

## 13. Glow's language model (Groq), optional

Until you approve access to `api.groq.com`, leave `LLM_PROVIDER=none` in both environments.
Glow then answers from the catalogue alone. Later: console.groq.com → API Keys → Create →
`GROQ_API_KEY` (secret) and `LLM_PROVIDER=groq`.

## 13b. Payments (Paystack, D-107 to D-113)

Two settings are **required** in both environments, even before Paystack is set up:

- `PAYMENTS_PROVIDER`: `none` to start (checkout answers "payments unavailable", everything free still works), `paystack` once the keys are in.
- `VAT_RATE_PCT`: the VAT rate in percent, included in every price. Confirm it with your accountant; 7.5 is Nigeria's standard rate.

To take payments, follow "Payments" in [RUNBOOK.md](RUNBOOK.md): test keys in **staging** first (`PAYSTACK_SECRET_KEY` as a secret, `PAYMENTS_RETURN_URL`, the webhook URL in Paystack's dashboard), then the test-mode smoke run, then live keys in **production** only.

**Producer payouts (P3, D-114 to D-121).** Once `PAYMENTS_PROVIDER=paystack`, one more setting is **required**:

- `PAYOUT_WITHHOLDING_PCT`: the tax rate in percent withheld from producers' monthly shares. Confirm it with your accountant; `0` means nothing is withheld. The API won't start without it, and `deploy/check_env.py` reports it missing.

Optional, with defaults: `PAYOUT_RESERVE_PCT` (10), `PAYOUT_RESERVE_DAYS` (60), `PAYOUT_MINIMUM_NGN` (5000), `PAYOUT_ACCOUNT_HOLD_HOURS` (48), `PAYOUTS_TWO_PERSON` (false). In Paystack's dashboard: enable Transfers, turn off OTP for API transfers, and fund the balance before the first run. The webhook URL is the same one. Steps: "Payouts" in [RUNBOOK.md](RUNBOOK.md).

**Producer trust (P4, D-122 to D-127).** All optional; without them the watermark, leak trace and takedown queue still work.

- `YOUTUBE_API_KEY` (secret): turns on the daily YouTube search for copies. Steps: "Producer trust" in [RUNBOOK.md](RUNBOOK.md).
- `YOUTUBE_OWN_CHANNEL_IDS`, `YOUTUBE_DAILY_SEARCHES` (40): our own channels to skip, and the daily search cap.
- `TAKEDOWN_CONTACT_NAME`, `TAKEDOWN_CONTACT_EMAIL`: who signs takedown notice drafts.
- `WATERMARK_RETENTION_DAYS` (730): how long a watermark code can be traced.

## 14. Fixed settings

These are the same for every deployment. Put them in **both** GitHub environments as
variables:

| Name | Value |
| --- | --- |
| `COUNTRY_HEADER` | `cf-ipcountry` |
| `CITY_HEADER` | `cf-ipcity` |
| `CLIENT_IP_HEADER` | `cf-connecting-ip` |
| `SESSION_COOKIE_DOMAIN` | `<domain>` |

And per environment:

| Name | Production | Staging |
| --- | --- | --- |
| `ENVIRONMENT` | `production` | `staging` |
| `SESSION_COOKIE_NAME` | `ag_session` | `ag_staging_session` |
| `PUBLIC_WEB_URL`, `CORS_ORIGINS`, `WEB_URL` | `https://<domain>` | `https://staging.<domain>` |
| `PUBLIC_API_URL`, `API_URL` | `https://api.<domain>` | `https://api-staging.<domain>` |

## 15. Backup keys

1. Install age (`brew install age`, or `sudo apt install age`), then on your laptop:
   ```bash
   age-keygen -o afterglow-backup.key     # YOUR key: the only way to read a backup
   age-keygen -o afterglow-drill.key      # the daily restore test's key
   ```
2. Store `afterglow-backup.key` in your password manager **and** print it on paper, kept
   somewhere safe. Then delete the file from the laptop. It never goes into GitHub.
3. Healthchecks.io: sign up (free) → Add check → name `afterglow backup`, period **1 day**,
   grace **2 hours** → copy its ping URL.

**Where (GitHub production):**
- `BACKUP_AGE_RECIPIENT` (variable): the `# public key: age1…` line of `afterglow-backup.key`,
  without `# public key: `.
- `BACKUP_DRILL_IDENTITY` (secret): the whole content of `afterglow-drill.key`. Then delete
  that file too.
- `BACKUP_HEARTBEAT_URL` (variable): the Healthchecks.io ping URL.

**Check:** step 20.

## 16. The web app (Vercel)

1. Sign up at vercel.com. For the demo, Hobby is fine. Before real users, upgrade to
   **Pro**: Hobby forbids commercial use.
2. Create two projects **without** connecting Git. Deploys come from GitHub Actions, after
   the API (connecting Git would deploy the web app before its API). On your laptop, in the
   repository:
   ```bash
   npx vercel@69 login
   npx vercel@69 project add afterglow-production
   npx vercel@69 project add afterglow-staging
   ```
3. In each project → Settings → General: **Root Directory** `frontend`, Framework
   **Next.js**. Settings → Functions: region **Frankfurt (fra1)**, next to the API's
   database.
4. Settings → Environment Variables, environment **Production** only (yes, for the staging
   project too: "Production" is Vercel's word for its main deployment):

   | Name | afterglow-production | afterglow-staging |
   | --- | --- | --- |
   | `DEPLOY_ENV` | `production` | `staging` |
   | `NEXT_PUBLIC_API_MODE` | `live` | `live` |
   | `NEXT_PUBLIC_API_URL` | `https://api.<domain>` | `https://api-staging.<domain>` |
   | `NEXT_PUBLIC_MEDIA_URL` | `https://media.<domain>` | `https://media-staging.<domain>` |
   | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | step 11 | step 11 |
   | `NEXT_PUBLIC_SENTRY_DSN` | step 12 (web) | step 12 (web) |
   | `RENDER_KEY` (Sensitive) | production's, step 3 | staging's, step 3 |
   | `UPLOAD_ORIGIN` | the R2 endpoint, step 7 | the R2 endpoint |
   | `LIVEKIT_ORIGIN` | production's `wss://…` | staging's `wss://…` |

   Do **not** set `NEXT_PUBLIC_API_LIVE_AREAS`.
5. Settings → Domains: production project: `<domain>` and `www.<domain>` (redirect to
   `<domain>`); staging project: `staging.<domain>`. Vercel shows a DNS record for each. Add
   it in Cloudflare → DNS as **DNS only** (grey cloud).
6. Account Settings → Tokens → Create → scope your team → copy it.
7. Each project → Settings → General: copy the **Project ID**. The **Team ID** (Org ID) is
   in team Settings → General.

**Where (each GitHub environment):** `VERCEL_TOKEN` (secret), `VERCEL_ORG_ID` and
`VERCEL_PROJECT_ID` (variables; the project for that environment).

**Check:** each domain shows **Valid Configuration** in Vercel.

## 17. Check every setting

GitHub has no "export", so check by name. On your laptop, list what each environment needs:

```bash
python3 deploy/check_env.py names --store github    # GitHub, both environments
python3 deploy/check_env.py names --store vercel    # Vercel, both projects
```

Besides those, each GitHub environment needs the deploy settings from steps 5, 6, 8 and 16:
`SSH_HOST`, `SSH_USER`, `SSH_KNOWN_HOSTS`, `SSH_PRIVATE_KEY`, `SSH_ACCESS_CLIENT_ID`,
`SSH_ACCESS_CLIENT_SECRET`, `VERCEL_TOKEN`, `VERCEL_ORG_ID`,
`VERCEL_PROJECT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MEDIA_ZONE`, `WEB_URL`,
`API_URL`, `MEDIA_URL`.

The deploy itself checks everything again before it changes anything (step 18). It names
whatever is missing or wrong, without showing any value.

**Check:** every name from both lists is in each GitHub environment and Vercel project.

## 18. First deploy: staging

1. GitHub → Actions → **Deploy** → Run workflow → environment `staging` → Run.
2. Watch it. If "Check settings" fails, it lists each missing or wrong setting and why. Fix
   those and run it again.
3. When it is green, on the server load the placeholder catalogue (staging only: production
   carries licensed titles only, D-088) and make yourself admin. Sign up first at
   `https://staging.<domain>/signup`, then:
   ```bash
   ssh afterglow
   cd /srv/afterglow/repo
   docker compose -p afterglow-staging -f deploy/compose.yml exec api python -m app.cli seed-catalogue
   docker compose -p afterglow-staging -f deploy/compose.yml exec api python -m app.cli grant-role <your email> admin
   docker compose -p afterglow-staging -f deploy/compose.yml exec api python -m app.cli storage-check
   ```

**Check:**
- The workflow's last step, Smoke test, ends with `✓ smoke test passed`.
- The tunnel `afterglow-staging` shows **Healthy** in Cloudflare.
- `storage-check` ends with every step passed.
- On your phone, `https://staging.<domain>`: Home shows titles; sign in works; Studio opens
  (`/studio`) after two-step sign-in; Studio → System health shows API, Database, Redis,
  Background workers and Media delivery all OK; a short MP4 uploaded in Studio processes
  and plays.

## 19. Production

1. Actions → Deploy → Run workflow → environment `production` → Run → **Review deployments**
   → Approve.
2. Sign up at `https://<domain>/signup`, then make yourself admin (as in step 18, with
   `-p afterglow-production`, and only `grant-role` and `storage-check`).

**Check:** the smoke test passes; `https://<domain>` loads on your phone; Studio → System
health is all OK.

From now on, every change that passes CI on `main` goes to staging by itself. Production
changes only when you run this step again.

## 20. Backups

1. Actions → **Backup** → Run workflow.

**Check:** the run is green, and its log ends with
`round trip: the stored copy restores to the same N rows` and `backup complete`. R2 →
`afterglow-backups` holds `postgres/production/afterglow-production-….dump.age` and its
`.sha256`. Healthchecks.io shows the check as **up**.

It then runs every night at 03:17 Lagos time. A failed run emails you (GitHub), and a
missing run emails you (Healthchecks.io). Once a quarter, do a real restore with your own
key: RUNBOOK → "Restore a backup".

## 21. Uptime checks (UptimeRobot)

1. Sign up at uptimerobot.com (Free: 50 monitors every 5 minutes).
2. Add monitors (HTTP(s), every 5 minutes, alerts to your email, and the mobile app if you like):
   - `https://<domain>/` → expect 200
   - `https://api.<domain>/api/v1/health/ready`, type **Keyword**, keyword `"worker":"ok"`.
     It turns red if the API, its database or Redis is down (the page answers 503), or if the
     background workers stop.
   - `https://staging.<domain>/` (optional)

**Check:** all monitors are green. Then take the API offline for ten minutes: on the server,
`cd /srv/afterglow/repo && docker compose -p afterglow-production -f deploy/compose.yml stop tunnel`.
UptimeRobot should email you within about 5 minutes. Bring it back with `… start tunnel`,
and a second email says it is up.

## 22. Try a rollback (on staging)

1. Actions → **Rollback** → Run workflow → environment `staging`, parts `everything` → Run.

**Check:** the run is green; its smoke test passes; Studio → System health is all OK. Then
run **Deploy** for staging again to go back to the latest release.

When production needs it: Actions → Rollback → `production`. From a terminal with the
GitHub CLI: `gh workflow run rollback.yml -f environment=production`. It takes about a
minute and touches no data (RUNBOOK → "Roll back").

---

## What goes where: summary

| Where | What |
| --- | --- |
| GitHub `production` and `staging` environments | Everything the server needs (step 17's list), the deploy settings, and, in production only, the backup settings |
| Vercel projects | The web settings in step 16 |
| Media edge Workers | `MEDIA_TOKEN_KEYS` only |
| Your password manager | Every key, plus the backup key (also on paper) |
| Nowhere | The repository, chats, emails, screenshots |

If a key leaks: make a new one at the provider, put it in the same place, run Deploy for
that environment, then delete the old key at the provider. For `MEDIA_TOKEN_KEYS`, follow
RUNBOOK → Accounts and keys → 9.7 to switch keys without stopping playback.
