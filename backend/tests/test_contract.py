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
