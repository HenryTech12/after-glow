"""The API surface the web app relies on (frontend/lib/api/client.ts): every account endpoint
is published, under /api/v1, with these methods. A route renamed or dropped fails here."""

from httpx import AsyncClient

EXPECTED = {
    ("get", "/api/v1/auth/session"),
    ("post", "/api/v1/auth/signup"),
    ("post", "/api/v1/auth/login"),
    ("post", "/api/v1/auth/logout"),
    ("post", "/api/v1/auth/verify"),
    ("post", "/api/v1/auth/verify/resend"),
    ("post", "/api/v1/auth/password/forgot"),
    ("post", "/api/v1/auth/password/reset"),
    ("post", "/api/v1/auth/password/change"),
    ("get", "/api/v1/auth/sessions"),
    ("post", "/api/v1/auth/sessions/revoke-all"),
    ("get", "/api/v1/auth/google/start"),
    ("get", "/api/v1/auth/google/callback"),
    ("post", "/api/v1/auth/mfa/totp/setup"),
    ("post", "/api/v1/auth/mfa/totp/enable"),
    ("delete", "/api/v1/auth/mfa/totp"),
    ("post", "/api/v1/auth/mfa/verify"),
    ("post", "/api/v1/auth/mfa/backup-codes"),
    ("post", "/api/v1/auth/restore"),
    ("get", "/api/v1/profiles"),
    ("post", "/api/v1/profiles"),
    ("patch", "/api/v1/profiles/{profile_id}"),
    ("delete", "/api/v1/profiles/{profile_id}"),
    ("post", "/api/v1/profiles/{profile_id}/select"),
    ("get", "/api/v1/me/library"),
    ("put", "/api/v1/me/watchlist"),
    ("put", "/api/v1/me/progress"),
    ("delete", "/api/v1/me/progress/{title_id}"),
    ("post", "/api/v1/me/merge-guest"),
    ("get", "/api/v1/me/settings"),
    ("put", "/api/v1/me/settings"),
    ("get", "/api/v1/me/export"),
    ("delete", "/api/v1/me"),
    ("get", "/api/v1/studio/me"),
    ("get", "/api/v1/studio/users"),
    ("put", "/api/v1/studio/users/{user_id}/roles"),
    # Catalogue (Increment 5)
    ("get", "/api/v1/home"),
    ("get", "/api/v1/catalogue/facets"),
    ("get", "/api/v1/catalogue/scope"),
    ("get", "/api/v1/titles"),
    ("get", "/api/v1/titles/{key}"),
    ("get", "/api/v1/titles/{key}/similar"),
    ("get", "/api/v1/people/{slug}/titles"),
    ("get", "/api/v1/search"),
    ("get", "/api/v1/search/popular"),
    ("get", "/api/v1/studio/titles"),
    ("post", "/api/v1/studio/titles"),
    ("get", "/api/v1/studio/titles/{title_id}"),
    ("patch", "/api/v1/studio/titles/{title_id}"),
    ("delete", "/api/v1/studio/titles/{title_id}"),
    ("put", "/api/v1/studio/titles/{title_id}/rights"),
    ("post", "/api/v1/studio/titles/{title_id}/status"),
    # Episodes (Increment 9b)
    ("put", "/api/v1/studio/titles/{title_id}/episodes/{episode_id}/release"),
    ("get", "/api/v1/studio/licences/expiring"),
    ("get", "/api/v1/studio/collections"),
    ("patch", "/api/v1/studio/collections/{collection_id}"),
    ("post", "/api/v1/studio/collections/{collection_id}/move"),
    # Uploads (Increment 6)
    ("post", "/api/v1/studio/uploads"),
    ("get", "/api/v1/studio/uploads/{upload_id}"),
    ("post", "/api/v1/studio/uploads/{upload_id}/parts"),
    ("post", "/api/v1/studio/uploads/{upload_id}/complete"),
    ("delete", "/api/v1/studio/uploads/{upload_id}"),
    ("get", "/api/v1/studio/jobs"),
    ("post", "/api/v1/studio/jobs/{job_id}/retry"),
    # Subtitles (Increment 7b)
    ("get", "/api/v1/studio/titles/{title_id}/subtitles"),
    ("post", "/api/v1/studio/titles/{title_id}/subtitles"),
    ("get", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}"),
    ("put", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}"),
    ("delete", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}"),
    ("post", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}/approve"),
    ("post", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}/withdraw"),
    ("post", "/api/v1/studio/titles/{title_id}/subtitles/{track_id}/retry"),
    # Playback (Increment 8)
    ("post", "/api/v1/playback/{key}"),
    ("post", "/api/v1/playback/sessions/{session_id}/heartbeat"),
    ("post", "/api/v1/playback/sessions/{session_id}/end"),
    ("put", "/api/v1/me/playback-preferences"),
}


async def test_openapi_publishes_the_account_endpoints(client: AsyncClient) -> None:
    spec = (await client.get("/api/v1/openapi.json")).json()
    published = {
        (method, path)
        for path, item in spec["paths"].items()
        for method in item
        if method in {"get", "post", "put", "patch", "delete"}
    }
    assert published >= EXPECTED, sorted(EXPECTED - published)
    assert all(
        path.startswith("/api/v1/") or path in {"/healthz", "/readyz", "/metrics"}
        for _, path in published
    )


async def test_session_info_schema_matches_the_web_app(client: AsyncClient) -> None:
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["SessionInfo"]["properties"]) == {"user", "profile", "profiles_count"}
    assert set(schemas["UserOut"]["properties"]) == {
        "id",
        "email",
        "display_name",
        "email_verified",
        "providers",
        "created_at",
    }
    assert set(schemas["ProfileOut"]["properties"]) == {
        "id",
        "name",
        "avatar",
        "kids",
        "max_age",
        "data_mode",
        "preferences",
        "onboarded",
        "circles",
    }
    assert set(schemas["ProgressRecordIO"]["properties"]) == {
        "title_id",
        "slug",
        "kind",
        "episode",
        "next_episode",
        "position_sec",
        "duration_sec",
        "finished",
        "updated_at",
        "episodes",
    }


async def test_account_hardening_schemas(client: AsyncClient) -> None:
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["SignupAccepted"]["properties"]) == {"status", "email"}
    assert set(schemas["BackupCodes"]["properties"]) == {"backup_codes"}
    assert set(schemas["DeletionScheduled"]["properties"]) == {"delete_after"}
    assert "challenge" in schemas["LoginIn"]["properties"]
    assert "next" in schemas["SignupIn"]["properties"]
    assert "mfa_backup_codes_left" in schemas["StudioMe"]["properties"]


async def test_subtitle_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts StudioSubtitleTrack, StudioSubtitles and JobSubtitles."""
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    track = {
        "id",
        "origin",
        "audio_order",
        "language",
        "label",
        "status",
        "progress",
        "cue_count",
        "version",
        "engine",
        "language_probability",
        "error",
        "reviewed_by",
        "reviewed_at",
        "updated_at",
    }
    assert set(schemas["SubtitleTrackOut"]["properties"]) == track
    assert set(schemas["SubtitleTrackDetail"]["properties"]) == track | {"cues"}
    assert set(schemas["SubtitleTracks"]["properties"]) == {"asset_id", "duration_sec", "items"}
    assert set(schemas["CueOut"]["properties"]) == {"start", "end", "text"}
    assert set(schemas["SaveCuesIn"]["properties"]) == {"cues", "version"}
    assert set(schemas["UploadSubtitlesIn"]["properties"]) == {
        "language",
        "label",
        "format",
        "data",
    }
    assert set(schemas["JobSubtitles"]["properties"]) == {
        "id",
        "language",
        "label",
        "status",
        "progress",
        "error",
    }
    assert "subtitles" in schemas["ProcessingJobOut"]["properties"]
    # Auto subtitles run beside the job (D-073): no job stage of their own.
    assert "subtitles" not in schemas["ProcessingJobOut"]["properties"]["stage"]["enum"]


async def test_playback_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts PlaybackSession, PlaybackHeartbeat and QoeBatch (D-075)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    schemas = spec["components"]["schemas"]
    assert set(schemas["PlaybackSessionOut"]["properties"]) == {
        "session_id",
        "session_key",
        "heartbeat_sec",
        "token",
        "title_id",
        "slug",
        "title",
        "kind",
        "episode",
        "next_episode",
        "duration_sec",
        "expires_at",
        "sources",
        "renditions",
        "markers",
        "thumbnails",
        "poster_url",
        "subtitles",
        "translatable_languages",
        "audio_tracks",
        "resume_position_sec",
        "preferences",
        "max_height",
        "premium",
        "ad",
        "watermark",
    }
    assert set(schemas["SourceOut"]["properties"]) == {"codec", "url", "codecs"}
    assert set(schemas["PlaybackRendition"]["properties"]) == {
        "codec",
        "height",
        "average_bps",
        "peak_bps",
    }
    assert set(schemas["SubtitleOut"]["properties"]) == {"id", "language", "label", "source", "url"}
    assert set(schemas["SpriteOut"]["properties"]) == {
        "url",
        "sheets",
        "interval_sec",
        "columns",
        "rows",
        "count",
        "width",
        "height",
    }
    assert set(schemas["HeartbeatIn"]["properties"]) == {"key", "position_sec", "playing", "qoe"}
    assert set(schemas["HeartbeatOut"]["properties"]) == {
        "token",
        "expires_at",
        "heartbeat_sec",
        "holds_screen",
    }
    # An end comes as JSON or as a text/plain beacon; its body is documented on the route.
    end = spec["paths"]["/api/v1/playback/sessions/{session_id}/end"]["post"]["requestBody"]
    assert set(end["content"]) == {"application/json", "text/plain"}
    for media in end["content"].values():
        assert set(media["schema"]["properties"]) == {"key", "position_sec", "qoe"}
        assert media["schema"]["required"] == ["key"]
    assert set(schemas["QoeBatch"]["properties"]) == {
        "seq",
        "codec",
        "startup_ms",
        "start_height",
        "max_height",
        "played_sec",
        "rebuffer_sec",
        "rebuffer_count",
        "bits",
        "errors",
    }


CIRCLE_ROUTES = {
    ("get", "/api/v1/circles/{title}"),
    ("get", "/api/v1/circles/{title}/events"),
    ("post", "/api/v1/circles/{title}/comments"),
    ("post", "/api/v1/circles/{title}/reactions"),
    ("delete", "/api/v1/circles/comments/{comment_id}"),
    ("put", "/api/v1/circles/comments/{comment_id}/like"),
    ("delete", "/api/v1/circles/comments/{comment_id}/like"),
    ("post", "/api/v1/circles/comments/{comment_id}/report"),
    ("post", "/api/v1/circles/comments/{comment_id}/block-author"),
    ("get", "/api/v1/studio/moderation/comments"),
    ("post", "/api/v1/studio/moderation/comments/{comment_id}"),
    ("get", "/api/v1/studio/moderation/bans"),
    ("post", "/api/v1/studio/moderation/bans"),
    ("delete", "/api/v1/studio/moderation/bans/{ban_id}"),
    ("get", "/api/v1/studio/moderation/blocked-words"),
    ("post", "/api/v1/studio/moderation/blocked-words"),
    ("post", "/api/v1/studio/moderation/blocked-words/test"),
    ("delete", "/api/v1/studio/moderation/blocked-words/{word}"),
}


async def test_circle_and_moderation_routes_are_published(client: AsyncClient) -> None:
    """frontend/lib/api/circles.ts and the moderation calls in frontend/lib/api/studio.ts."""
    paths = (await client.get("/api/v1/openapi.json")).json()["paths"]
    published = {(method, path) for path, ops in paths.items() for method in ops}
    assert not CIRCLE_ROUTES - published


async def test_blocked_word_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts BlockedWord and BlockedWordTest (D-077)."""
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["BlockedWordOut"]["properties"]) == {
        "word",
        "kind",
        "language",
        "source",
        "added_by",
        "created_at",
    }
    assert set(schemas["BlockedWords"]["properties"]) == {"items"}
    assert set(schemas["BlockedWordIn"]["properties"]) == {"word", "language"}
    assert set(schemas["WordTestIn"]["properties"]) == {"text", "word"}
    assert set(schemas["WordTestOut"]["properties"]) == {"refused", "code", "message", "matches"}


async def test_episode_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts Episode, StudioEpisode, ProcessingJob.episode and
    UploadSession.episode_id (D-079)."""
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["EpisodeOut"]["properties"]) == {
        "id",
        "number",
        "title",
        "synopsis",
        "runtime_min",
        "still",
        "still_srcset",
        "releases_at",
    }
    assert set(schemas["StudioEpisodeOut"]["properties"]) == {
        "id",
        "number",
        "title",
        "runtime_min",
        "markers",
        "status",
        "publish_at",
        "video",
        "job_id",
        "duration_sec",
        "synopsis",
        "still",
    }
    assert set(schemas["EpisodeReleaseIn"]["properties"]) == {"status", "publish_at"}
    assert set(schemas["JobEpisode"]["properties"]) == {"id", "season", "number", "title"}
    assert "episode" in schemas["ProcessingJobOut"]["properties"]
    assert "episode_id" in schemas["UploadCreate"]["properties"]
    assert "episode_id" in schemas["UploadSessionOut"]["properties"]


P = "/api/v1/parties"
PARTY_ROUTES = {
    ("get", P),
    ("post", P),
    ("get", f"{P}/home"),
    ("get", f"{P}/people"),
    ("post", f"{P}/join"),
    ("get", f"{P}/{{party_id}}"),
    ("patch", f"{P}/{{party_id}}"),
    ("post", f"{P}/{{party_id}}/invite"),
    ("post", f"{P}/{{party_id}}/accept"),
    ("post", f"{P}/{{party_id}}/decline"),
    ("post", f"{P}/{{party_id}}/leave"),
    ("post", f"{P}/{{party_id}}/code"),
    ("post", f"{P}/{{party_id}}/transfer"),
    ("post", f"{P}/{{party_id}}/cancel"),
    ("post", f"{P}/{{party_id}}/end"),
    ("post", f"{P}/{{party_id}}/watch-again"),
    ("put", f"{P}/{{party_id}}/reminder"),
    ("delete", f"{P}/{{party_id}}/members/{{member}}"),
    ("put", f"{P}/{{party_id}}/members/{{member}}/mute"),
    ("post", f"{P}/{{party_id}}/requests/{{member}}/{{answer}}"),
    ("put", f"{P}/{{party_id}}/playback"),
    ("get", f"{P}/{{party_id}}/messages"),
    ("post", f"{P}/{{party_id}}/messages"),
    ("delete", f"{P}/{{party_id}}/messages/{{message_id}}"),
    ("post", f"{P}/{{party_id}}/messages/{{message_id}}/report"),
    ("post", f"{P}/{{party_id}}/messages/{{message_id}}/block-author"),
    ("post", f"{P}/{{party_id}}/reactions"),
    ("post", f"{P}/{{party_id}}/call/token"),
    ("put", f"{P}/{{party_id}}/call/camera"),
    ("post", f"{P}/{{party_id}}/call/mute"),
    ("post", f"{P}/{{party_id}}/call/mute-all"),
    ("get", "/api/v1/notifications"),
    ("post", "/api/v1/notifications/read"),
}


async def test_party_and_notification_routes_are_published(client: AsyncClient) -> None:
    """frontend/lib/api/social.ts (parties live area) and the notification bell (D-080)."""
    paths = (await client.get("/api/v1/openapi.json")).json()["paths"]
    published = {(method, path) for path, ops in paths.items() for method in ops}
    assert not PARTY_ROUTES - published, sorted(PARTY_ROUTES - published)


async def test_party_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts Party, PartyMessage, AppNotification and the call layer."""
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["PartyOut"]["properties"]) == {
        "id",
        "title",
        "episode_id",
        "host",
        "role",
        "status",
        "starts_at",
        "ends_at",
        "members",
        "invited",
        "requests",
        "muted",
        "locked",
        "approve_code_joins",
        "shared_control",
        "code",
        "code_expires_at",
        "playback",
        "server_time",
        "eligible",
        "ineligible_reason",
        "reminder",
        "recap",
        "max_members",
        "me",
        "request",
        "call",
    }
    assert set(schemas["Person"]["properties"]) == {"id", "name", "avatar", "following"}
    assert set(schemas["PartyPlayback"]["properties"]) == {"position_sec", "playing", "updated_at"}
    assert set(schemas["CallInfo"]["properties"]) == {"available", "reason", "video_slots"}
    assert set(schemas["PartyMessageOut"]["properties"]) == {
        "id",
        "party_id",
        "kind",
        "author",
        "text",
        "reply_to",
        "created_at",
        "mine",
    }
    assert set(schemas["CallTokenOut"]["properties"]) == {
        "url",
        "token",
        "room",
        "identity",
        "can_video",
        "expires_at",
    }
    assert set(schemas["JoinOut"]["properties"]) == {"status", "party"}
    assert set(schemas["NotificationOut"]["properties"]) == {
        "id",
        "kind",
        "title",
        "body",
        "href",
        "created_at",
        "read",
        "party_id",
        "actionable",
        "count",
    }
    # NotificationKind in types.ts, Party requests (D-083) and film arrivals (D-092) included.
    assert set(schemas["NotificationOut"]["properties"]["kind"]["enum"]) == {
        "party_invite",
        "party_request",
        "party_reminder",
        "party_live",
        "party_cancelled",
        "new_episode",
        "mention",
        "reply",
        "request_arrived",
        "producer_approved",
        "producer_declined",
        "group_posts",
    }
    # PartyQueueItem in types.ts: the Studio queue for reported party chat (D-084).
    assert set(schemas["PartyQueueItem"]["properties"]) == {
        "id",
        "party_id",
        "title_name",
        "text",
        "status",
        "author_name",
        "author_ref",
        "reports",
        "notes",
        "created_at",
    }
    # AccountSettings.privacy in types.ts.
    assert set(schemas["Privacy"]["properties"]) == {
        "circle_mode",
        "who_can_invite",
        "party_requests",
        "history_visibility",
    }


async def test_glow_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts GlowRequest, GlowIntent, GlowPick and GlowReply (D-087)."""
    schemas = (await client.get("/api/v1/openapi.json")).json()["components"]["schemas"]
    assert set(schemas["GlowIn"]["properties"]) == {"text", "mood", "constraints"}
    assert set(schemas["GlowConstraints"]["properties"]) == {
        "max_minutes",
        "language",
        "group_size",
    }
    assert set(schemas["GlowIntentOut"]["properties"]) == {
        "kind",
        "moods",
        "genres",
        "countries",
        "language",
        "max_minutes",
        "group_size",
        "family",
        "style",
    }
    assert set(schemas["GlowIntentOut"]["properties"]["style"]["enum"]) == {"en", "pcm"}
    assert set(schemas["GlowPick"]["properties"]) == {"title", "why"}
    assert set(schemas["GlowOut"]["properties"]) == {
        "reply",
        "intent",
        "picks",
        "source",
        "can_start_party",
    }
    assert set(schemas["GlowOut"]["properties"]["source"]["enum"]) == {
        "model",
        "catalogue",
        "refused",
    }


async def test_producer_dashboard_schema_matches_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts ProducerDashboard (D-090, D-091)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    assert "get" in spec["paths"]["/api/v1/studio/dashboard"]
    schemas = spec["components"]["schemas"]
    assert set(schemas["ProducerDashboard"]["properties"]) == {
        "source",
        "scope",
        "days",
        "timezone",
        "since",
        "until",
        "totals",
        "earnings",
        "daily",
        "titles",
        "places",
        "scenes",
    }
    assert set(schemas["ProducerDashboard"]["properties"]["source"]["enum"]) == {"live", "demo"}
    assert set(schemas["DashboardTotals"]["properties"]) == {"plays", "views", "watch_seconds"}
    assert set(schemas["DashboardEarnings"]["properties"]) == {"amount_kobo", "currency"}
    assert set(schemas["DashboardDay"]["properties"]) == {"day", "views", "watch_seconds"}
    assert set(schemas["DashboardTitle"]["properties"]) == {
        "title_id",
        "title",
        "status",
        "plays",
        "views",
        "watch_seconds",
        "completion_rate",
        "retention",
    }
    assert set(schemas["DashboardPlaces"]["properties"]) == {
        "countries",
        "cities",
        "other_city_views",
    }
    assert set(schemas["DashboardCountry"]["properties"]) == {"country", "name", "views"}
    assert set(schemas["DashboardCity"]["properties"]) == {"city", "country", "views"}
    assert set(schemas["DashboardScene"]["properties"]) == {
        "title_id",
        "title",
        "episode_id",
        "episode_label",
        "start_sec",
        "end_sec",
        "reactions",
        "emoji",
    }


async def test_film_request_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts FilmRequest and DemandDashboard (D-092)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    assert {"get", "post"} <= set(paths["/api/v1/requests"])
    assert "delete" in paths["/api/v1/requests/{request_id}"]
    assert "get" in paths["/api/v1/studio/requests"]
    for action in ("link", "decline", "reopen"):
        assert "post" in paths[f"/api/v1/studio/requests/{action}"]
    schemas = spec["components"]["schemas"]
    assert set(schemas["FilmRequestIn"]["properties"]) == {"title_text", "title_id", "year", "note"}
    assert set(schemas["FilmRequestOut"]["properties"]) == {
        "id",
        "kind",
        "title_text",
        "year",
        "note",
        "status",
        "decline_reason",
        "title",
        "created_at",
        "arrived_at",
        "already_requested",
    }
    assert set(schemas["RequestedTitle"]["properties"]) == {"id", "slug", "title"}
    assert set(schemas["DemandDashboard"]["properties"]) == {"days", "totals", "groups"}
    assert set(schemas["DemandTotals"]["properties"]) == {
        "requests",
        "in_period",
        "groups",
        "open",
        "linked",
        "declined",
        "arrived",
    }
    assert set(schemas["DemandGroup"]["properties"]) == {
        "key",
        "label",
        "kind",
        "status",
        "decline_reason",
        "requests",
        "in_period",
        "arrived",
        "first_at",
        "last_at",
        "years",
        "countries",
        "notes",
        "title",
        "suggestions",
    }
    assert set(schemas["DemandTitle"]["properties"]) == {"id", "slug", "title", "status"}
    assert set(schemas["DemandCountry"]["properties"]) == {"country", "requests"}


async def test_producer_onboarding_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts ProducerApplication, TitleAgreement and EpisodeStill (D-101
    to D-104)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("get", "/producer-agreement"),
        ("get", "/producer-applications/me"),
        ("post", "/producer-applications"),
        ("post", "/producer-applications/{application_id}/withdraw"),
        ("get", "/studio/applications"),
        ("post", "/studio/applications/{application_id}/approve"),
        ("post", "/studio/applications/{application_id}/decline"),
        ("get", "/studio/titles/{title_id}/agreement"),
        ("post", "/studio/titles/{title_id}/agreement"),
        ("put", "/studio/titles/{title_id}/agreement/terms"),
        ("get", "/studio/titles/{title_id}/episodes/{episode_id}/frames"),
        ("post", "/studio/titles/{title_id}/episodes/{episode_id}/still/upload"),
        ("post", "/studio/titles/{title_id}/episodes/{episode_id}/still"),
        ("delete", "/studio/titles/{title_id}/episodes/{episode_id}/still"),
    ):
        assert method in paths[f"/api/v1{path}"], path
    schemas = spec["components"]["schemas"]
    application = {
        "id",
        "status",
        "legal_name",
        "company",
        "applicant_role",
        "country",
        "phone",
        "website",
        "film_title",
        "film_kind",
        "film_year",
        "film_language",
        "synopsis",
        "screener_url",
        "rights_statement",
        "note",
        "created_at",
        "decided_at",
        "decline_reason",
    }
    assert set(schemas["ApplicationOut"]["properties"]) == application
    assert set(schemas["ApplicationIn"]["properties"]) == (
        application - {"id", "status", "created_at", "decided_at", "decline_reason"}
    ) | {"confirmed"}
    assert set(schemas["QueuedApplication"]["properties"]) == application | {
        "account_email",
        "account_name",
        "earlier",
    }
    assert set(schemas["MyApplication"]["properties"]) == {"application", "is_creator", "can_apply"}
    assert set(schemas["ApplicationQueue"]["properties"]) == {"items", "pending"}
    assert set(schemas["AgreementOut"]["properties"]) == {
        "version",
        "placeholder",
        "notice",
        "heading",
        "body",
    }
    declarations = {
        "licensor",
        "signer_name",
        "signer_capacity",
        "territory_mode",
        "territories",
        "term_years",
        "downloads",
        "clips",
        "guest_playback",
        "translation",
        "music_basis",
        "music_tracks",
        "cast_consent",
        "minors",
        "guardian_consent",
    }
    assert set(schemas["AcceptanceIn"]["properties"]) == declarations | {
        "agreement_version",
        "revenue_share_pct",
        "effective_from",
        "music_confirmed",
        "authorised",
    }
    assert set(schemas["AcceptanceOut"]["properties"]) == declarations | {
        "id",
        "agreement_version",
        "placeholder",
        "text",
        "text_sha256",
        "revenue_share_pct",
        "revenue_effective_from",
        "accepted_at",
        "ends_at",
    }
    assert set(schemas["MusicTrack"]["properties"]) == {"title", "rights_holder", "licence"}
    assert set(schemas["TitleAgreement"]["properties"]) == {
        "status",
        "required",
        "agreement",
        "acceptance",
        "terms",
    }
    assert set(schemas["RevenueTermsIn"]["properties"]) == {"share_pct", "effective_from"}
    assert set(schemas["RevenueTermsOut"]["properties"]) == {
        "share_pct",
        "effective_from",
        "default",
        "can_edit",
    }
    assert set(schemas["EpisodeStill"]["properties"]) == {
        "status",
        "source",
        "src",
        "srcset",
        "error",
    }
    assert {"agreement"} <= set(schemas["StudioTitle"]["properties"])
    assert {"synopsis", "still"} <= set(schemas["StudioEpisodeOut"]["properties"])
    assert {"still", "still_srcset"} <= set(schemas["EpisodeOut"]["properties"])
    assert set(schemas["StillUpload"]["properties"]) == {"key", "url", "headers"}
    assert set(schemas["StillFrames"]["properties"]) == {"items", "expires_at"}


async def test_monetisation_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts billing, premiere and ad types (D-107 to D-113)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("get", "/billing/offers"),
        ("post", "/billing/checkout"),
        ("post", "/billing/verify"),
        ("get", "/billing/me"),
        ("post", "/billing/subscription/cancel"),
        ("post", "/payments/paystack/webhook"),
        ("get", "/studio/payments"),
        ("post", "/studio/payments/{payment_id}/refund"),
        ("get", "/premieres/{key}/access"),
        ("get", "/studio/titles/{title_id}/premiere"),
        ("put", "/studio/titles/{title_id}/premiere"),
        ("delete", "/studio/titles/{title_id}/premiere"),
        ("get", "/ads/banner"),
        ("post", "/ads/events"),
        ("get", "/studio/ads"),
        ("post", "/studio/ads"),
        ("patch", "/studio/ads/{ad_id}"),
        ("delete", "/studio/ads/{ad_id}"),
        ("post", "/studio/ads/{ad_id}/image/upload"),
        ("post", "/studio/ads/{ad_id}/image"),
        ("get", "/studio/ads/{ad_id}/stats"),
    ):
        assert method in paths[f"/api/v1{path}"], path
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    assert props("Offers") == {
        "available",
        "currency",
        "vat_rate_pct",
        "prices_include_vat",
        "premium",
        "renewing_channels",
        "one_period_channels",
        "benefits",
        "free_max_height",
        "premium_max_height",
        "grace_days",
    }
    assert props("PremiumOffer") == {"interval", "price_kobo", "vat_kobo", "days"}
    assert props("CheckoutIn") == {"item", "renew", "title", "party_id", "seats"}
    assert props("CheckoutOut") == {
        "reference",
        "authorization_url",
        "amount_kobo",
        "vat_kobo",
        "status",
    }
    payment = {
        "id",
        "reference",
        "purpose",
        "item",
        "status",
        "amount_kobo",
        "vat_kobo",
        "vat_rate_pct",
        "channel",
        "title_slug",
        "created_at",
        "paid_at",
        "refund_state",
        "refunded_kobo",
    }
    assert props("PaymentOut") == payment
    assert props("StudioPayment") == payment | {
        "account",
        "email",
        "refundable_kobo",
        "refunds",
    }
    assert props("StudioPayments") == {"items", "next_cursor", "totals"}
    assert props("SubscriptionOut") == {
        "status",
        "interval",
        "renews",
        "price_kobo",
        "current_period_end",
        "grace_until",
        "cancelled_at",
    }
    assert props("TicketOut") == {"title", "title_slug", "source", "starts_at", "ends_at"}
    assert props("BillingMe") == {
        "premium",
        "ads",
        "max_height",
        "downloads",
        "subscription",
        "tickets",
        "payments",
    }
    assert props("RefundIn") == {"amount_kobo", "reason", "end_access"}
    assert props("RefundOut") == {
        "id",
        "amount_kobo",
        "status",
        "reason",
        "end_access",
        "created_at",
        "processed_at",
    }
    assert props("PremiereIn") == {"starts_at", "ends_at", "price_kobo", "access_hours"}
    assert props("PremiereOut") == {
        "starts_at",
        "ends_at",
        "price_kobo",
        "vat_kobo",
        "access_hours",
        "state",
    }
    assert props("PremiereAccess") == {
        "premiere",
        "needs_ticket",
        "ticket",
        "can_buy",
        "party_seats_left",
        "reason",
    }
    assert props("AdOut") == {
        "id",
        "placement",
        "sponsor",
        "headline",
        "click_url",
        "images",
        "seconds",
        "skip_after",
        "token",
    }
    assert props("AdEventIn") == {"token", "event"}
    ad_fields = {
        "placement",
        "name",
        "sponsor",
        "headline",
        "click_url",
        "starts_at",
        "ends_at",
        "weight",
        "seconds",
        "skip_after",
        "territories",
    }
    assert props("AdIn") == ad_fields
    assert props("AdPatch") == (ad_fields - {"placement"}) | {"status"}
    assert props("StudioAd") == ad_fields | {
        "id",
        "status",
        "image_status",
        "image_error",
        "images",
        "last_30_days",
    }
    assert props("AdTotals") == {"impressions", "clicks", "skips", "completes"}
    assert props("AdDay") == {"day", "impressions", "clicks", "skips", "completes"}
    assert props("AdImageUploadIn") == {"content_type", "size", "sha256"}
    assert props("AdImageUpload") == {"key", "url", "headers"}


async def test_payout_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts payout types (D-114 to D-121)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("get", "/me"),
        ("get", "/banks"),
        ("post", "/account/resolve"),
        ("post", "/account/confirm"),
        ("delete", "/account/pending"),
        ("get", "/statements/{line_id}.csv"),
        ("get", "/statements/{line_id}.pdf"),
        ("get", "/runs"),
        ("post", "/runs"),
        ("get", "/runs/{run_id}"),
        ("post", "/runs/{run_id}/approve"),
        ("delete", "/runs/{run_id}"),
        ("get", "/export.csv"),
        ("get", "/ad-revenue"),
        ("post", "/ad-revenue"),
        ("delete", "/ad-revenue/{entry_id}"),
        ("get", "/flags"),
        ("post", "/flags"),
        ("post", "/flags/{session_id}/{reason}/clear"),
        ("get", "/blocklist"),
        ("post", "/blocklist"),
        ("delete", "/blocklist/{user_id}"),
    ):
        assert method in paths[f"/api/v1/studio/payouts{path}"], path
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    account = {"id", "bank_name", "last4", "account_name", "status", "hold_until", "created_at"}
    assert props("PayoutAccountOut") == account
    assert props("AccountResolveIn") == {"bank_code", "account_number"}
    assert props("AccountResolveOut") == {"token", "bank_name", "last4", "account_name"}
    assert props("AccountConfirmIn") == {"token", "password"}
    assert props("PayoutsMe") == {
        "account",
        "pending",
        "balance_kobo",
        "reserve_held_kobo",
        "next_reserve_release",
        "minimum_kobo",
        "withholding_pct",
        "reserve_pct",
        "reserve_days",
        "hold_hours",
        "statements",
    }
    assert props("PayoutStatementRow") == {
        "line_id",
        "month",
        "run_status",
        "earnings_kobo",
        "payable_kobo",
        "status",
        "transfer_reference",
        "transfer_status",
    }
    run = {
        "id",
        "month",
        "status",
        "digest",
        "figures",
        "prepared_by",
        "prepared_at",
        "approved_by",
        "approved_at",
        "total_payable_kobo",
        "paying",
    }
    assert props("PayoutRunOut") == run
    assert props("PayoutRunDetail") == run | {"lines"}
    assert props("PayoutLineOut") == {
        "id",
        "producer_id",
        "producer_name",
        "producer_email",
        "licensor",
        "earnings_kobo",
        "withholding_kobo",
        "reserve_kobo",
        "released_kobo",
        "carried_kobo",
        "payable_kobo",
        "status",
        "bank_name",
        "account_last4",
        "account_name",
        "name_differs",
        "earnings",
        "transfers",
    }
    assert props("PayoutEarningOut") == {
        "title_id",
        "title_name",
        "kind",
        "views",
        "qualified_minutes",
        "excluded_minutes",
        "gross_kobo",
        "fees_kobo",
        "share_bp",
        "share_kobo",
    }
    assert props("PayoutTransferOut") == {
        "id",
        "attempt",
        "reference",
        "amount_kobo",
        "status",
        "failure",
        "completed_at",
    }
    assert props("AdRevenueIn") == {"month", "sponsor", "amount_ngn", "ad_id", "note"}
    assert props("WatchFlagOut") == {
        "session_id",
        "reason",
        "note",
        "title_id",
        "user_id",
        "qualified_at",
        "credited_minutes",
        "device",
        "cleared_at",
        "clear_note",
    }
    assert props("PayoutBlockOut") == {"user_id", "display_name", "reason", "created_at"}


async def test_protection_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts producer-trust types (D-122 to D-127)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("post", "/piracy-reports"),
        ("post", "/studio/protection/trace"),
        ("get", "/studio/protection/accounts/{user_id}"),
        ("post", "/studio/protection/accounts/{user_id}/restrict"),
        ("post", "/studio/protection/accounts/{user_id}/lift"),
        ("get", "/studio/titles/{title_id}/protection"),
        ("put", "/studio/titles/{title_id}/protection"),
        ("get", "/studio/takedowns"),
        ("post", "/studio/takedowns"),
        ("get", "/studio/takedowns/{case_id}"),
        ("post", "/studio/takedowns/{case_id}/status"),
        ("post", "/studio/takedowns/{case_id}/notes"),
        ("get", "/studio/takedowns/{case_id}/notice"),
        ("post", "/studio/takedowns/{case_id}/notice-copied"),
        ("get", "/studio/monitor"),
        ("get", "/studio/monitor/hits"),
        ("post", "/studio/monitor/hits/{hit_id}/dismiss"),
        ("post", "/studio/monitor/hits/{hit_id}/open-case"),
        ("post", "/studio/monitor/run"),
        ("get", "/appeals/{token}"),
        ("post", "/appeals/{token}"),
        ("get", "/studio/protection/appeals"),
        ("post", "/studio/protection/appeals/{appeal_id}/decide"),
    ):
        assert method in paths[f"/api/v1{path}"], path
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    assert "watermark" in props("PlaybackSessionOut")
    # Appeals (D-128): the holder's view never carries an email or any other account detail.
    assert props("AppealView") == {
        "status",
        "reason",
        "suspended",
        "premieres",
        "restricted_at",
        "expires_at",
        "submitted_at",
        "decided_at",
    }
    assert props("AppealOut") == {
        "id",
        "user_id",
        "email",
        "display_name",
        "status",
        "reason",
        "suspended",
        "premieres",
        "code",
        "message",
        "restricted_at",
        "submitted_at",
        "decided_at",
        "decision_note",
        "still_suspended",
        "still_blocked",
    }
    assert props("AppealPage") == {"items", "next_cursor", "open"}
    assert props("AppealDecisionIn") == {"outcome", "note"}
    assert props("TraceOut") == {
        "code",
        "issued_at",
        "reason",
        "title_id",
        "title",
        "episode_id",
        "session",
        "account",
    }
    assert props("TraceSession") == {
        "id",
        "device",
        "territory",
        "network_hash",
        "party_id",
        "started_at",
        "last_seen_at",
        "ended_at",
        "played_seconds",
    }
    assert props("TraceAccount") == {
        "id",
        "email",
        "display_name",
        "created_at",
        "suspended_at",
        "suspended_reason",
        "premiere_blocked",
        "watermarked_sessions",
    }
    assert props("AccountActionIn") == {"block_premieres", "suspend", "reason", "code"}
    assert props("AccountLiftIn") == {"premieres", "suspension", "note"}
    assert props("TitleProtectionOut") == {"title_id", "watermark_always", "updated_at"}
    assert props("PiracyReportIn") == {"title_id", "url", "platform", "note"}
    assert props("PiracyReportOut") == {"received", "platform"}
    case = {
        "id",
        "title_id",
        "title",
        "platform",
        "url",
        "status",
        "source",
        "reports",
        "created_at",
        "updated_at",
        "notice_sent_at",
        "removed_at",
        "closed_at",
    }
    assert props("TakedownCaseOut") == case
    assert props("TakedownDetailOut") == case | {"events", "can_manage"}
    assert props("TakedownEventOut") == {"kind", "status", "note", "actor", "at"}
    assert props("TakedownPage") == {"items", "next_cursor", "counts"}
    assert props("NoticeOut") == {"platform", "subject", "body", "where_to_send", "review_note"}
    assert props("MonitorHitOut") == {
        "id",
        "title_id",
        "title",
        "video_id",
        "url",
        "video_title",
        "channel_title",
        "published_at",
        "duration_sec",
        "reason",
        "status",
        "case_id",
        "found_at",
    }
    assert props("MonitorStatusOut") == {
        "enabled",
        "searches_per_day",
        "searched_today",
        "last_run_at",
        "titles_never_searched",
    }


async def test_food_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts food types (P5, D-129 to D-133)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("get", "/food/client.json"),
        ("get", "/food/link"),
        ("post", "/food/link"),
        ("delete", "/food/link"),
        ("get", "/food/oauth/callback"),
        ("get", "/food/tools"),
        ("post", "/food/tools/{name}"),
        ("post", "/food/quotes"),
        ("post", "/food/quotes/{quote_id}/place"),
        ("get", "/food/orders"),
        ("get", "/food/orders/{order_id}"),
    ):
        assert method in paths[f"/api/v1{path}"], path
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    assert props("FoodLinkOut") == {"enabled", "linked", "linked_at", "scopes"}
    assert props("FoodToolOut") == {"name", "description", "role", "input_schema"}
    assert props("FoodQuoteIn") == {"arguments", "title_id", "party_id", "tell_party"}
    assert props("FoodQuoteOut") == {
        "id",
        "amount_minor",
        "currency",
        "lines",
        "fees",
        "eta_min",
        "expires_at",
    }
    # No address and no items on an order: only what the pill and the party note need.
    assert props("FoodOrderOut") == {
        "id",
        "amount_minor",
        "currency",
        "payment",
        "status",
        "delivered",
        "title_id",
        "party_id",
        "told_party",
        "payment_url",
        "timeline",
        "created_at",
    }


async def test_community_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts community types (Increment 11, D-135 to D-140)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    g = "/groups/{group_id}"
    p = f"{g}/posts/{{post_id}}"
    for method, path in (
        ("get", "/groups"),
        ("post", "/groups"),
        ("get", g),
        ("post", f"{g}/join"),
        ("post", f"{g}/leave"),
        ("post", f"{g}/invite"),
        ("get", f"{g}/members"),
        ("put", f"{g}/members/{{person}}/role"),
        ("delete", f"{g}/members/{{person}}"),
        ("get", f"{g}/posts"),
        ("post", f"{g}/posts"),
        ("delete", p),
        ("put", f"{p}/vote"),
        ("put", f"{p}/side"),
        ("get", f"{p}/replies"),
        ("post", f"{p}/replies"),
        ("get", f"{g}/watchlist"),
        ("put", f"{g}/watchlist/{{title}}"),
        ("delete", f"{g}/watchlist/{{title}}"),
        ("get", f"{g}/events"),
        ("get", "/people"),
        ("put", "/people/{person}/follow"),
        ("delete", "/people/{person}/follow"),
        ("put", "/people/{person}/{kind}"),
        ("delete", "/people/{person}/{kind}"),
        ("get", "/me/safety"),
        ("get", "/titles/{title}/reviews"),
        ("get", "/titles/{title}/my-review"),
        ("put", "/titles/{title}/rating"),
        ("put", "/titles/{title}/review"),
        ("delete", "/titles/{title}/review"),
        ("post", "/reports"),
        ("get", "/studio/moderation"),
        ("post", "/studio/moderation/{report_id}"),
    ):
        assert method in paths[f"/api/v1{path}"], (method, path)
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    card = {"id", "slug", "title", "artwork", "is_new", "rating"}
    assert props("CardTitle") == card
    assert props("PostTitle") == card | {"year", "runtime_min"}
    assert props("FollowedPerson") == {"id", "name", "avatar", "following"}
    assert props("Safety") == {"blocked", "muted"}
    assert props("GroupOut") == {
        "id",
        "name",
        "description",
        "visibility",
        "role",
        "members_count",
        "members_preview",
        "cover",
        "invite_path",
        "created_at",
    }
    assert props("MemberOut") == {"id", "name", "avatar", "role", "you"}
    assert props("PollOut") == {"question", "options", "my_vote", "total"}
    assert props("DebateOut") == {"take", "agree", "disagree", "my_side", "replies"}
    assert props("PostOut") == {
        "id",
        "group_id",
        "author",
        "mine",
        "created_at",
        "spoiler",
        "kind",
        "text",
        "title",
        "poll",
        "debate",
        "folded",
    }
    # Clips arrive with Increment 14: until then a group post can't be one.
    assert set(schemas["PostIn"]["properties"]["kind"]["enum"]) == {
        "message",
        "title",
        "poll",
        "debate",
    }
    assert props("Posts") == {"items", "last_event_id"}
    assert props("ReplyOut") == {"id", "side", "author", "text", "created_at"}
    assert props("WatchItemOut") == {"title", "added_by", "added_at"}
    # No helpful count: nothing records helpful votes (D-140).
    assert props("ReviewOut") == {"id", "author", "rating", "body", "spoiler", "created_at"}
    assert props("MyReview") == {"rating", "review"}
    # The queue never names who reported.
    assert props("ModerationReport") == {
        "id",
        "target",
        "reason",
        "note",
        "excerpt",
        "status",
        "created_at",
    }
    assert set(schemas["ReportTarget"]["properties"]["kind"]["enum"]) == {
        "post",
        "reply",
        "review",
        "person",
    }


async def test_notification_email_and_push_schemas_match_the_web_app(client: AsyncClient) -> None:
    """frontend/lib/api/types.ts notification, email and push types (Increment 12, D-142 to
    D-146)."""
    spec = (await client.get("/api/v1/openapi.json")).json()
    paths = spec["paths"]
    for method, path in (
        ("get", "/notifications"),
        ("get", "/notifications/unread"),
        ("post", "/notifications/read"),
        ("get", "/push/config"),
        ("get", "/push/subscriptions"),
        ("post", "/push/subscriptions"),
        ("delete", "/push/subscriptions"),
        ("delete", "/push/subscriptions/{subscription_id}"),
        ("post", "/email/webhooks/brevo"),
        ("post", "/email/unsubscribe"),
        ("get", "/email/preferences"),
        ("put", "/email/preferences"),
        ("get", "/me/email-status"),
        ("post", "/me/email-status/resume"),
        ("get", "/studio/email"),
        ("post", "/auth/not-me"),
    ):
        assert method in paths[f"/api/v1{path}"], (method, path)
    schemas = spec["components"]["schemas"]

    def props(name: str) -> set[str]:
        return set(schemas[name]["properties"])

    assert "group_posts" in schemas["NotificationOut"]["properties"]["kind"]["enum"]
    assert props("UnreadOut") == {"unread"}
    assert props("PushConfig") == {"enabled", "public_key"}
    assert props("PushSubscribeIn") == {"endpoint", "keys", "data_saver_ok"}
    assert props("PushSubscriptionOut") == {
        "id",
        "label",
        "data_saver_ok",
        "created_at",
        "last_sent_at",
        "this_browser",
    }
    assert props("EmailPrefs") == {"scope", "address", "email"}
    assert props("UnsubscribeOut") == {"scope", "unsubscribed"}
    assert props("EmailStatus") == {"address", "state", "reason", "can_resume"}
    assert props("NotMeOut") == {"signed_out", "reset_sent"}
    assert props("QueueStatus") == {
        "day",
        "sent",
        "cap",
        "percent",
        "level",
        "warn_percent",
        "bulk_left",
        "party_left",
        "resets_at",
        "held",
        "digest_people",
        "digest_items",
        "suppressed_today",
    }
