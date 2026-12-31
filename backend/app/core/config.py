"""Application settings, read from the environment (never hardcoded secrets)."""

import base64
import re
from functools import lru_cache
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

# Placeholders that mark an unconfigured key: refused outside development and test.
DEV_SECRET_KEY = "dev-only-secret-key-not-for-deployment"  # noqa: S105
DEV_DATA_ENCRYPTION_KEY = "ZGV2LW9ubHktZGF0YS1rZXktbm90LWZvci1kZXBsb3k="
DEV_S3_ACCESS_KEY = "afterglow"
DEV_S3_SECRET_KEY = "afterglow-dev-secret"  # noqa: S105
# LiveKit's --dev mode key pair (public, documented by LiveKit); refused when deployed.
DEV_LIVEKIT_API_KEY = "devkey"
DEV_LIVEKIT_API_SECRET = "secret"  # noqa: S105
DEV_MEDIA_TOKEN_KEYS = "dev:dev-only-media-token-key-not-for-deployment"  # noqa: S105


X264_PRESETS = (
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    brand_name: str = "Afterglow"
    # The revenue share offered to producers unless an editor sets another for a title (D-105):
    # a percentage of the net revenue attributed to the title.
    producer_revenue_share_pct: float = Field(default=60.0, ge=0, le=100)
    environment: Literal["development", "test", "staging", "production"] = "development"
    log_level: str = "INFO"

    database_url: str = "postgresql+asyncpg://afterglow:afterglow@localhost:5432/afterglow"
    database_pool_size: int = 10
    database_max_overflow: int = 10
    redis_url: str = "redis://localhost:6379/0"
    # Connections each API process may hold to Redis. A request that finds them all busy waits
    # up to REDIS_POOL_TIMEOUT seconds for one (a burst queues; it does not fail at once).
    redis_max_connections: int = 200
    redis_pool_timeout: float = 5.0
    celery_broker_url: str | None = None

    # Comma-separated in the environment: CORS_ORIGINS=https://a.example,https://b.example
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:3000"]
    )
    sentry_dsn: str | None = None
    # The deployed git commit (deploy/release.sh sets it): Sentry groups errors by release.
    release: str = ""

    # Public origins: the web app (links in emails, OAuth return) and this API (OAuth callback).
    public_web_url: str = "http://localhost:3000"
    public_api_url: str = "http://localhost:8000"

    # Signing key for CSRF tokens and OAuth state, and the key that encrypts MFA secrets at rest
    # (32 bytes, urlsafe base64). The development values below are refused outside development
    # and test, so a deployment must set its own (never commit them).
    secret_key: str = DEV_SECRET_KEY
    data_encryption_key: str = DEV_DATA_ENCRYPTION_KEY

    # Session cookie (httpOnly). Production serves the API on a subdomain of the web app
    # (api.<domain>), so the cookie is same-site and Lax works; see D-065.
    session_cookie_name: str = "ag_session"
    session_cookie_domain: str | None = None
    session_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    # A session ends 30 days after sign-in whatever happens (absolute), or after 14 days unused
    # (idle). Neither is extended by use.
    session_absolute_days: int = 30
    session_idle_days: int = 14
    # Staff actions need a TOTP check this recent (spec 13: MFA for privileged roles).
    mfa_max_age_hours: int = 12

    # Google sign-in (OAuth 2.0 / OpenID Connect). Unset: the Google endpoints answer 503.
    google_client_id: str | None = None
    google_client_secret: str | None = None

    # Cloudflare Turnstile: the challenge after repeated failed sign-ins. Unset (development and
    # tests only): any non-empty answer passes. Staging and production refuse to start without it.
    turnstile_secret_key: str | None = None

    # Email (D-063): Brevo in production, Mailpit over SMTP in development.
    email_provider: Literal["brevo", "smtp"] = "smtp"
    email_from_address: str = "no-reply@afterglow.local"
    email_from_name: str = "Afterglow"
    brevo_api_key: str | None = None
    smtp_host: str = "localhost"
    smtp_port: int = 1025
    # Brevo's free plan sends 300 a day. Party email stops at cap - security reserve; bulk
    # email stops at cap - security reserve - party reserve. Security email is never held.
    email_daily_cap: int = 300
    email_security_reserve: int = 40
    email_party_reserve: int = 60
    # Logged once a day, and shown in the Studio, when today's sends reach this share of the cap.
    email_cap_warn_percent: int = 80
    # Brevo calls our bounce and complaint webhook with this bearer token (D-142): set the same
    # value in the webhook's authentication in Brevo. Required when EMAIL_PROVIDER=brevo.
    brevo_webhook_token: str | None = None
    # The daily digest goes out at this local hour (the person's quiet-hours time zone), or when
    # their quiet hours end if this hour falls inside them (D-143).
    email_digest_hour: int = 8

    # Web push (D-145): VAPID keys from `python -m app.cli vapid-keys`. Unset: push is off and
    # the settings page says so. The subject is how push services reach us (mailto: or https:).
    vapid_public_key: str | None = None
    vapid_private_key: str | None = None
    vapid_subject: str = "mailto:no-reply@afterglow.local"
    # Push endpoints must be on one of these hosts (or a subdomain): browsers' push services. We
    # never POST to an address a client made up (SSRF).
    push_service_hosts: tuple[str, ...] = (
        "fcm.googleapis.com",
        "updates.push.services.mozilla.com",
        "push.services.mozilla.com",
        "push.apple.com",
        "notify.windows.com",
    )

    # Catalogue (D-067). The viewer's territory comes from a country header set by the CDN at
    # the edge (Cloudflare: CF-IPCountry), trusted only when named here: the API must then be
    # reachable only through that CDN or the web app's server. Unset or unknown: DEFAULT_TERRITORY.
    country_header: str | None = None
    default_territory: str = "NG"
    # The CDN's city header for the producer dashboard's places (D-091; Cloudflare: cf-ipcity,
    # from the "Add visitor location headers" managed transform). Unset: no cities recorded.
    city_header: str | None = None
    # The visitor's IP as the edge saw it (D-096; Cloudflare: cf-connecting-ip). Trusted only
    # when named here, on the same terms as COUNTRY_HEADER: the API must be reachable only
    # through that edge (deploy/: a Cloudflare Tunnel, no published port). Unset: the socket
    # peer, which behind a proxy is the proxy, so rate limits per IP would all share one address.
    client_ip_header: str | None = None
    # The web app's server renders pages for viewers, so its requests arrive from its own address
    # and region. With this shared key (32+ characters, the same RENDER_KEY on the web server) its
    # requests may name the viewer's IP and country (X-Afterglow-Viewer-IP / -Country); without
    # the key those headers are ignored. Unset: server renders count as the web server's own.
    render_key: str | None = None
    # Rotation (D-069): while the web server moves to a new key, the old one stays accepted here.
    # Set RENDER_KEY to the new key and RENDER_KEY_PREVIOUS to the old, deploy the web server
    # with the new key, then clear RENDER_KEY_PREVIOUS.
    render_key_previous: str | None = None
    # Base TTL of cached catalogue answers, jittered by ±20 %.
    catalogue_cache_ttl: int = 60

    # Object storage (D-070): S3-compatible; MinIO locally, Cloudflare R2 in production. Buckets
    # are private. Presigned URLs are signed for S3_PUBLIC_ENDPOINT_URL, the address browsers
    # and the media sandbox use (the API may reach storage at another, internal one).
    s3_endpoint_url: str = "http://localhost:9000"
    s3_public_endpoint_url: str | None = None
    s3_region: str = "us-east-1"
    s3_access_key: str = DEV_S3_ACCESS_KEY
    s3_secret_key: str = DEV_S3_SECRET_KEY
    s3_bucket_media: str = "afterglow-media"
    s3_bucket_uploads: str = "afterglow-uploads"
    # Web origins allowed to PUT upload parts (the uploads bucket's CORS rule). Empty: CORS_ORIGINS.
    storage_cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # Studio uploads (spec 8.16, D-070).
    upload_part_size: int = 8 * 1024 * 1024
    upload_max_bytes: int = 50 * 1024**3
    # Storage a creator's uploads may hold, counting open uploads at their declared size.
    upload_quota_bytes: int = 50 * 1024**3
    upload_part_url_seconds: int = 3600
    # An unfinished upload is aborted after this many days (R2's lifecycle default is also 7).
    upload_session_days: int = 7

    # Untrusted media runs only in the sandbox container (D-070): no network but a relay to one
    # object, read-only filesystem, non-root, CPU/memory/process/time limits.
    sandbox_image: str = "afterglow-media-sandbox:3"
    sandbox_docker: str = "docker"
    # Where relay sockets are made; the same path must be visible to the Docker daemon (on a
    # containerized worker, mount it at the same path).
    # Each relay gets its own mkdtemp directory inside it.
    sandbox_socket_dir: str = "/tmp/afterglow-sandbox"  # noqa: S108
    sandbox_cpus: str = "1"
    sandbox_memory: str = "512m"
    sandbox_probe_seconds: int = 120
    # Bytes the relay serves one probe at most (a probe reads headers and indexes, not the film).
    sandbox_probe_max_bytes: int = 256 * 1024 * 1024
    # Encoding (D-071): one sandbox run per rendition, writing to a fresh directory under
    # sandbox_scratch_dir (the same path for the worker and the Docker daemon). A run's time
    # limit is base seconds plus the film's duration times the rendition's measured encode
    # speed, times the safety factor; memory grows with the picture size up to the cap.
    sandbox_scratch_dir: str = "/tmp/afterglow-scratch"  # noqa: S108
    # CPUs per encode: every rendition but the HD rungs, and the H.264 1080p rung (D-072);
    # each is capped at the worker's own CPU count.
    sandbox_encode_cpus: int = 2
    sandbox_encode_hd_cpus: int = 8
    sandbox_encode_720p_cpus: int = 4
    sandbox_encode_memory_max_mb: int = 4096
    sandbox_encode_base_seconds: int = 300
    sandbox_encode_time_safety: float = 4.0
    # Auto subtitles (D-073): speech-to-text at ingest, behind app.integrations.stt.
    stt_enabled: bool = True
    stt_provider: str = "sandbox_whisper"
    # A model baked into the sandbox image (its WHISPER_MODELS build argument).
    stt_model: str = "small"
    # Languages that get no auto draft (comma-separated ISO 639-1/-3 codes): measured too
    # inaccurate to be worth reviewing (D-074, D-076); their subtitles are uploaded instead.
    stt_auto_draft_off: str = "yo,ha"
    stt_beam_size: int = 5
    sandbox_stt_cpus: int = 4
    sandbox_stt_memory_mb: int = 4096
    sandbox_stt_base_seconds: int = 300
    # Measured speed (seconds of CPU run per second of audio) and the margin over it.
    sandbox_stt_seconds_per_audio_second: float = 0.5
    sandbox_stt_time_safety: float = 4.0
    # x264 and SVT-AV1 speed presets: slower presets spend more encode time for fewer bits.
    video_h264_preset: str = "slow"
    video_av1_preset: int = 8

    health_check_timeout: float = 2.0
    # A worker heartbeat older than this is reported as stale.
    worker_heartbeat_max_age: int = 90

    # Playback (Increment 8, D-075). Video comes from the media edge (a Cloudflare Worker in
    # front of R2; infra/media-edge locally) at MEDIA_PUBLIC_URL, never through the API. The
    # API signs path tokens with the first of MEDIA_TOKEN_KEYS ("kid:secret,..."); the edge
    # holds the same list and accepts every key in it, so a key is rotated by putting the new
    # one first, waiting PLAYBACK_TOKEN_SECONDS, then dropping the old.
    media_public_url: str = "http://localhost:9100"
    media_token_keys: str = DEV_MEDIA_TOKEN_KEYS
    # How long one token lasts. Players renew it on each heartbeat, well before it ends.
    playback_token_seconds: int = 900
    # How often players report in; a stream unheard of for PLAYBACK_STALE_SECONDS stops
    # counting towards the account's limit.
    playback_heartbeat_seconds: int = 60
    playback_stale_seconds: int = 180
    # Streams one account may play at once, on any devices (spec 8.7).
    playback_stream_limit: int = 2
    # A stream paused this long gives its screen back; pressing play claims one again (D-076).
    playback_paused_release_seconds: int = 1200

    # Movie Circles (D-077). Slow mode: one comment per person this often; and at most this
    # many an hour. A comment reported by this many people waits for a moderator.
    circle_slow_mode_seconds: int = 5
    circle_comments_per_hour: int = 30
    circle_report_hold: int = 3
    # Words refused in comments besides the built-in list (comma-separated, any language).
    circle_blocked_words: str = ""
    # Realtime (D-077): each channel keeps this many recent events for reconnect backfill;
    # reactions are summed and sent at most this often per title.
    realtime_backlog: int = 500
    # Open realtime sockets (D-077): per signed-in account, and per IP address for guests.
    realtime_connections_per_account: int = 5
    realtime_guest_connections_per_ip: int = 10
    realtime_reaction_flush_ms: int = 2000

    # Watch parties (D-080). People in one party, host included, and how many of them may
    # send camera video at once (the rest stay voice and avatar).
    party_max_members: int = 10
    party_video_slots: int = 8
    # A party stays joinable this long after the film's runtime has passed.
    party_end_grace_minutes: int = 30
    # Wrong codes per account before a lockout of PARTY_CODE_LOCK_MINUTES.
    party_code_failures: int = 5
    party_code_lock_minutes: int = 10
    # Code tries (right or wrong) per IP address in 10 minutes. High on purpose: a hostel,
    # campus or office shares one address; guessing is stopped by the per-account lockout.
    party_code_ip_attempts: int = 200

    # Glow (D-087): a language model behind integrations/llm, grounded in the catalogue. "groq"
    # needs GROQ_API_KEY; "standin" (development and tests only) answers from the candidates
    # with no network; "none" (the default) answers from the catalogue search alone.
    llm_provider: Literal["groq", "standin", "none"] = "none"
    groq_api_key: str | None = None
    groq_model: str = "llama-3.3-70b-versatile"
    # The model gets this long; past it Glow answers from the catalogue, inside 2 s in all.
    glow_llm_timeout_ms: int = 1500
    # Model calls per day across everyone (cost cap); past it, catalogue answers until midnight UTC.
    glow_daily_llm_calls: int = 5000
    # Requests per minute per account, or per IP address for guests.
    glow_per_minute: int = 12
    # A member unheard of (no open party socket) this long counts as gone: the host's role
    # moves on, and a party with nobody left ends.
    party_presence_stale_seconds: int = 45
    # Chat: one message per person this often, and at most this many a minute.
    party_chat_slow_mode_seconds: int = 2
    party_chat_per_minute: int = 20
    party_report_hold: int = 2

    # Calls in parties (D-081): a LiveKit server (self-hosted or LiveKit Cloud). Empty URL
    # turns the call layer off; the party still syncs and chats.
    livekit_url: str = "ws://localhost:7880"
    livekit_api_url: str = "http://localhost:7880"
    livekit_api_key: str = DEV_LIVEKIT_API_KEY
    livekit_api_secret: str = DEV_LIVEKIT_API_SECRET
    livekit_token_seconds: int = 4 * 3600

    # Payments (P2, D-107): Paystack only. "none" turns checkout off (no Premium, no tickets);
    # "paystack" needs PAYSTACK_SECRET_KEY. Outside production only test keys (sk_test_) are
    # accepted. PAYSTACK_BASE_URL points at the local Paystack stand-in in development and CI
    # (python -m app.integrations.payments.stub); staging and production must use Paystack's.
    payments_provider: Literal["none", "paystack"] = "none"
    paystack_secret_key: str | None = None
    paystack_base_url: str = "https://api.paystack.co"
    # Where Paystack sends the browser back after paying (the web app's return page).
    payments_return_url: str = "http://localhost:3000/billing/return"
    # Prices in naira, VAT included (D-108). A changed price makes a new Paystack plan for new
    # subscriptions; existing subscribers keep the price they signed up at.
    premium_monthly_price_ngn: int = Field(default=1500, ge=100, le=1_000_000)
    premium_yearly_price_ngn: int = Field(default=15000, ge=100, le=10_000_000)
    premiere_ticket_default_ngn: int = Field(default=1000, ge=100, le=1_000_000)
    premiere_ticket_default_hours: int = Field(default=48, ge=1, le=24 * 14)
    # VAT included in every price (D-108). 7.5 % is Nigeria's standard rate: confirm it.
    vat_rate_pct: float = Field(default=7.5, ge=0, le=50)
    # Days Premium keeps working after a renewal payment fails, while Paystack retries.
    billing_grace_days: int = Field(default=3, ge=0, le=30)
    # Highest rung each plan may play (D-110); the media edge enforces it.
    free_max_height: int = Field(default=720, ge=240, le=2160)
    premium_max_height: int = Field(default=1080, ge=240, le=2160)
    # House ads on the free tier (D-111): before the film only, never during it.
    ads_enabled: bool = True
    # Where ads come from (D-111): only our own house/sponsor slots for now.
    ads_provider: Literal["house"] = "house"
    ads_preroll_every_minutes: int = Field(default=30, ge=0, le=24 * 60)

    # Producer payouts (P3, D-114 to D-121).
    payout_timezone: str = "Africa/Lagos"
    payout_reserve_pct: float = Field(default=10.0, ge=0, le=50)
    payout_reserve_days: int = Field(default=60, ge=0, le=365)
    payout_minimum_ngn: int = Field(default=5000, ge=0, le=10_000_000)
    # Withheld from each month's share and remitted by the platform (D-119). No built-in rate:
    # required when deployed with payments on, confirmed with the owner's accountant (0 is a
    # valid answer, but it has to be given). Unset counts as 0 in development and tests.
    payout_withholding_pct: float | None = Field(default=None, ge=0, le=50)
    payout_account_hold_hours: int = Field(default=48, ge=0, le=24 * 14)
    payout_transfer_attempts: int = Field(default=3, ge=1, le=9)
    # A different admin approves than the one who prepared the run.
    payouts_two_person: bool = False
    # Suspicious watch time (D-115).
    fraud_max_hours_per_day: float = Field(default=16, gt=0, le=24)
    fraud_max_views_per_title_day: int = Field(default=5, ge=1, le=100)
    fraud_max_accounts_per_network: int = Field(default=25, ge=2, le=10_000)

    # Producer trust (P4, D-122 to D-127).
    # How long a watermark code still traces to its session and account (D-122).
    watermark_retention_days: int = Field(default=730, ge=30, le=3650)
    # Who takedown notices come from (D-125); blank fields show as placeholders in the notice.
    takedown_contact_name: str = ""
    takedown_contact_email: str = ""
    # The daily YouTube search for suspected copies (D-126): off without a key. Each search costs
    # 100 units of the free 10,000 a day, each look-up of up to 50 videos 1 more.
    youtube_api_key: str | None = None
    youtube_base_url: str = "https://www.googleapis.com/youtube/v3"
    youtube_daily_searches: int = Field(default=40, ge=1, le=95)
    # Our own channels, whose uploads are never suspects.
    youtube_own_channel_ids: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # Food ordering with Chowdeck (P5, D-129 to D-133): off until the owner turns it on. Each
    # account links its own Chowdeck account over OAuth; Chowdeck's MCP server does the rest.
    food_enabled: bool = False
    chowdeck_mcp_url: str = "https://console-api.chowdeck.com/mcp"
    # Our OAuth client ID: the HTTPS URL of our client metadata document. Unset means the one
    # this API serves, {PUBLIC_API_URL}/api/v1/food/client.json.
    chowdeck_client_id: str | None = None
    # How long a discovered tool list is reused before tools/list is asked again.
    food_tools_cache_seconds: int = Field(default=600, ge=30, le=86_400)

    @field_validator(
        "session_cookie_domain",
        "google_client_id",
        "google_client_secret",
        "turnstile_secret_key",
        "groq_api_key",
        "paystack_secret_key",
        "country_header",
        "city_header",
        "render_key",
        "s3_public_endpoint_url",
        "payout_withholding_pct",
        "youtube_api_key",
        "s3_public_endpoint_url",
        "chowdeck_client_id",
        mode="before",
    )
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        return None if value == "" else value

    @field_validator("default_territory")
    @classmethod
    def _territory(cls, value: str) -> str:
        if len(value) != 2 or not value.isalpha():
            raise ValueError("DEFAULT_TERRITORY must be an ISO 3166-1 alpha-2 code")
        return value.upper()

    @field_validator(
        "cors_origins", "storage_cors_origins", "youtube_own_channel_ids", mode="before"
    )
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def _deployed_secrets(self) -> "Settings":
        try:
            key_bytes = len(base64.urlsafe_b64decode(self.data_encryption_key))
        except ValueError:
            key_bytes = 0
        if key_bytes != 32:
            raise ValueError("DATA_ENCRYPTION_KEY must be 32 bytes, URL-safe base64 encoded")
        if self.environment in ("staging", "production"):
            if self.secret_key == DEV_SECRET_KEY or len(self.secret_key) < 32:
                raise ValueError("SECRET_KEY must be set to a random value of 32+ characters")
            if self.data_encryption_key == DEV_DATA_ENCRYPTION_KEY:
                raise ValueError("DATA_ENCRYPTION_KEY must be set")
            if (
                not self.s3_access_key
                or not self.s3_secret_key
                or self.s3_secret_key == DEV_S3_SECRET_KEY
                or self.s3_access_key == DEV_S3_ACCESS_KEY
            ):
                raise ValueError("S3_ACCESS_KEY and S3_SECRET_KEY must be set")
            if self.livekit_url and (
                self.livekit_api_key == DEV_LIVEKIT_API_KEY
                or self.livekit_api_secret == DEV_LIVEKIT_API_SECRET
                or len(self.livekit_api_secret) < 32
            ):
                raise ValueError("LIVEKIT_API_KEY and LIVEKIT_API_SECRET (32+ chars) must be set")
            if not self.turnstile_secret_key:
                raise ValueError("TURNSTILE_SECRET_KEY must be set")
            if self.render_key is None:
                raise ValueError("RENDER_KEY must be set (shared with the web server, D-067)")
            for name, key in (
                ("RENDER_KEY", self.render_key),
                ("RENDER_KEY_PREVIOUS", self.render_key_previous),
            ):
                if key is not None and len(key) < 32:
                    raise ValueError(f"{name} must be 32+ random characters")
            if self.render_key == self.render_key_previous:
                raise ValueError("RENDER_KEY_PREVIOUS must differ from RENDER_KEY")
            if self.media_token_keys == DEV_MEDIA_TOKEN_KEYS:
                raise ValueError("MEDIA_TOKEN_KEYS must be set (shared with the media edge)")
            if any(len(secret) < 32 for _kid, secret in self.media_keys):
                raise ValueError("MEDIA_TOKEN_KEYS secrets must be 32+ random characters")
            if self.llm_provider == "standin":
                raise ValueError("LLM_PROVIDER=standin is for development and tests only")
            if self.llm_provider == "groq" and not self.groq_api_key:
                raise ValueError("GROQ_API_KEY must be set when LLM_PROVIDER=groq")
            if self.email_provider == "brevo" and not self.brevo_api_key:
                raise ValueError("BREVO_API_KEY must be set when EMAIL_PROVIDER=brevo")
            if self.email_provider == "brevo" and len(self.brevo_webhook_token or "") < 32:
                raise ValueError(
                    "BREVO_WEBHOOK_TOKEN must be 32+ random characters when EMAIL_PROVIDER=brevo"
                )
            if bool(self.vapid_public_key) != bool(self.vapid_private_key):
                raise ValueError("Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither")
            if self.vapid_public_key and not self.vapid_subject.startswith(("mailto:", "https://")):
                raise ValueError("VAPID_SUBJECT must be a mailto: or https:// address")
            if self.payments_provider == "paystack" and (
                self.paystack_base_url.rstrip("/") != "https://api.paystack.co"
            ):
                raise ValueError("PAYSTACK_BASE_URL must be https://api.paystack.co when deployed")
            if self.payments_provider == "paystack" and not self.payments_return_url.startswith(
                f"{self.public_web_url.rstrip('/')}/"
            ):
                raise ValueError("PAYMENTS_RETURN_URL must be a page of PUBLIC_WEB_URL")
            if self.youtube_base_url.rstrip("/") != "https://www.googleapis.com/youtube/v3":
                raise ValueError(
                    "YOUTUBE_BASE_URL must be https://www.googleapis.com/youtube/v3 when deployed"
                )
            if self.food_enabled and not self.chowdeck_mcp_url.startswith("https://"):
                raise ValueError("CHOWDECK_MCP_URL must be an https:// URL when deployed")
            if self.food_enabled and not self.food_client_id.startswith("https://"):
                raise ValueError("Chowdeck needs an https:// client ID: set PUBLIC_API_URL")
            if self.payments_provider == "paystack" and self.payout_withholding_pct is None:
                raise ValueError(
                    "PAYOUT_WITHHOLDING_PCT must be set when deployed (confirm it with the "
                    "accountant; 0 means none)"
                )
        if self.payments_provider == "paystack":
            key = self.paystack_secret_key or ""
            if not key.startswith(("sk_test_", "sk_live_")) or len(key) < 20:
                raise ValueError("PAYSTACK_SECRET_KEY must be a Paystack secret key (sk_...)")
            if key.startswith("sk_live_") and not self.is_production:
                raise ValueError("Only Paystack test keys (sk_test_) outside production")
        if not 0 <= self.email_digest_hour <= 23:
            raise ValueError("EMAIL_DIGEST_HOUR must be an hour from 0 to 23")
        if not 1 <= self.email_cap_warn_percent <= 100:
            raise ValueError("EMAIL_CAP_WARN_PERCENT must be between 1 and 100")
        if self.premium_max_height < self.free_max_height:
            raise ValueError("PREMIUM_MAX_HEIGHT must be at least FREE_MAX_HEIGHT")
        try:
            ZoneInfo(self.payout_timezone)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("PAYOUT_TIMEZONE must be an IANA time zone") from exc
        # S3 and R2 multipart limits: parts of 5 MiB to 5 GiB (all but the last), 10,000 parts.
        if not 5 * 1024**2 <= self.upload_part_size <= 5 * 1024**3:
            raise ValueError("UPLOAD_PART_SIZE must be between 5 MiB and 5 GiB")
        if -(-self.upload_max_bytes // self.upload_part_size) > 10_000:
            raise ValueError("UPLOAD_MAX_BYTES needs more than 10,000 parts of UPLOAD_PART_SIZE")
        if self.video_h264_preset not in X264_PRESETS:
            raise ValueError(f"VIDEO_H264_PRESET must be one of {', '.join(X264_PRESETS)}")
        if not 0 <= self.video_av1_preset <= 13:
            raise ValueError("VIDEO_AV1_PRESET must be between 0 and 13")
        if not 1 <= self.sandbox_encode_cpus <= 64:
            raise ValueError("SANDBOX_ENCODE_CPUS must be between 1 and 64")
        if not 1 <= self.sandbox_encode_hd_cpus <= 64:
            raise ValueError("SANDBOX_ENCODE_HD_CPUS must be between 1 and 64")
        if not 1 <= self.sandbox_encode_720p_cpus <= 64:
            raise ValueError("SANDBOX_ENCODE_720P_CPUS must be between 1 and 64")
        if self.sandbox_encode_memory_max_mb < 1024:
            raise ValueError("SANDBOX_ENCODE_MEMORY_MAX_MB must be at least 1024")
        if self.stt_provider not in ("sandbox_whisper",):
            raise ValueError("STT_PROVIDER must be sandbox_whisper")
        if self.stt_model not in ("tiny", "base", "small", "medium"):
            raise ValueError("STT_MODEL must be tiny, base, small or medium")
        _ = self.stt_drafts_off  # raises on a malformed list
        if not 1 <= self.stt_beam_size <= 10:
            raise ValueError("STT_BEAM_SIZE must be between 1 and 10")
        if not 1 <= self.sandbox_stt_cpus <= 64:
            raise ValueError("SANDBOX_STT_CPUS must be between 1 and 64")
        if self.sandbox_stt_memory_mb < 1024:
            raise ValueError("SANDBOX_STT_MEMORY_MB must be at least 1024")
        if self.sandbox_stt_seconds_per_audio_second <= 0 or self.sandbox_stt_time_safety < 1:
            raise ValueError("SANDBOX_STT_SECONDS_PER_AUDIO_SECOND and _TIME_SAFETY are too low")
        if not self.media_keys:
            raise ValueError("MEDIA_TOKEN_KEYS must hold at least one kid:secret")
        if not 120 <= self.playback_token_seconds <= 3600:
            raise ValueError("PLAYBACK_TOKEN_SECONDS must be between 120 and 3600")
        if not 15 <= self.playback_heartbeat_seconds <= self.playback_token_seconds // 3:
            raise ValueError(
                "PLAYBACK_HEARTBEAT_SECONDS must be 15+ and at most a third of the token's life"
            )
        if self.playback_stale_seconds < 2 * self.playback_heartbeat_seconds:
            raise ValueError("PLAYBACK_STALE_SECONDS must be at least two heartbeats")
        if not 1 <= self.playback_stream_limit <= 20:
            raise ValueError("PLAYBACK_STREAM_LIMIT must be between 1 and 20")
        if not 10 <= self.redis_max_connections <= 10_000:
            raise ValueError("REDIS_MAX_CONNECTIONS must be between 10 and 10000")
        if not 0.1 <= self.redis_pool_timeout <= 60:
            raise ValueError("REDIS_POOL_TIMEOUT must be between 0.1 and 60 seconds")
        if not 1 <= self.circle_slow_mode_seconds <= 600:
            raise ValueError("CIRCLE_SLOW_MODE_SECONDS must be between 1 and 600")
        if not 1 <= self.circle_comments_per_hour <= 1000:
            raise ValueError("CIRCLE_COMMENTS_PER_HOUR must be between 1 and 1000")
        if not 1 <= self.circle_report_hold <= 100:
            raise ValueError("CIRCLE_REPORT_HOLD must be between 1 and 100")
        if not 50 <= self.realtime_backlog <= 10_000:
            raise ValueError("REALTIME_BACKLOG must be between 50 and 10000")
        if not 250 <= self.realtime_reaction_flush_ms <= 30_000:
            raise ValueError("REALTIME_REACTION_FLUSH_MS must be between 250 and 30000")
        if not 2 * self.playback_heartbeat_seconds <= self.playback_paused_release_seconds:
            raise ValueError("PLAYBACK_PAUSED_RELEASE_SECONDS must be at least two heartbeats")
        if self.realtime_connections_per_account < 1 or self.realtime_guest_connections_per_ip < 1:
            raise ValueError("Realtime connection caps must be at least 1")
        if not 2 <= self.party_max_members <= 50:
            raise ValueError("PARTY_MAX_MEMBERS must be between 2 and 50")
        if not 0 <= self.party_video_slots <= min(self.party_max_members, 25):
            raise ValueError("PARTY_VIDEO_SLOTS must be between 0 and min(PARTY_MAX_MEMBERS, 25)")
        if not 1 <= self.party_code_failures <= 50 or not self.party_code_lock_minutes >= 1:
            raise ValueError("PARTY_CODE_FAILURES must be 1-50 and the lock at least a minute")
        if not 10 <= self.party_code_ip_attempts <= 10_000:
            raise ValueError("PARTY_CODE_IP_ATTEMPTS must be between 10 and 10000")
        if not 300 <= self.glow_llm_timeout_ms <= 1800:
            raise ValueError("GLOW_LLM_TIMEOUT_MS must be 300-1800 (Glow answers within 2 s)")
        if not 0 <= self.glow_daily_llm_calls <= 10_000_000:
            raise ValueError("GLOW_DAILY_LLM_CALLS must be 0-10000000")
        if not 1 <= self.glow_per_minute <= 600:
            raise ValueError("GLOW_PER_MINUTE must be 1-600")
        if not 15 <= self.party_presence_stale_seconds <= 600:
            raise ValueError("PARTY_PRESENCE_STALE_SECONDS must be between 15 and 600")
        if not 0 <= self.party_end_grace_minutes <= 240:
            raise ValueError("PARTY_END_GRACE_MINUTES must be between 0 and 240")
        if not 300 <= self.livekit_token_seconds <= 24 * 3600:
            raise ValueError("LIVEKIT_TOKEN_SECONDS must be between 300 and 86400")
        if self.sandbox_encode_time_safety < 1:
            raise ValueError("SANDBOX_ENCODE_TIME_SAFETY must be at least 1")
        return self

    @property
    def food_client_id(self) -> str:
        return (
            self.chowdeck_client_id or f"{self.public_api_url.rstrip('/')}/api/v1/food/client.json"
        )

    @property
    def food_redirect_uri(self) -> str:
        return f"{self.public_api_url.rstrip('/')}/api/v1/food/oauth/callback"

    @property
    def circle_extra_words(self) -> frozenset[str]:
        from app.modules.circles.filters import normalise

        words = (normalise(w) for w in self.circle_blocked_words.split(","))
        return frozenset(w for w in words if w)

    @property
    def stt_drafts_off(self) -> frozenset[str]:
        from app.integrations.stt.languages import language_key

        codes = [c.strip().lower() for c in self.stt_auto_draft_off.split(",") if c.strip()]
        for code in codes:
            if not re.fullmatch(r"[a-z]{2,3}", code):
                raise ValueError(f"STT_AUTO_DRAFT_OFF: {code!r} is not a language code")
        return frozenset(language_key(c) for c in codes)

    @property
    def media_keys(self) -> list[tuple[str, str]]:
        from app.integrations.cdn import parse_keys

        return parse_keys(self.media_token_keys)

    @property
    def storage_origins(self) -> list[str]:
        return self.storage_cors_origins or self.cors_origins

    @property
    def storage_public_url(self) -> str:
        return self.s3_public_endpoint_url or self.s3_endpoint_url

    @property
    def cookie_secure(self) -> bool:
        return self.environment in ("staging", "production")

    @property
    def google_enabled(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret)

    @property
    def broker_url(self) -> str:
        return self.celery_broker_url or self.redis_url

    @property
    def withholding_pct(self) -> float:
        """The payout withholding rate in percent; unset (development and tests only) is 0."""
        return self.payout_withholding_pct or 0.0

    @property
    def is_production(self) -> bool:
        return self.environment == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()
