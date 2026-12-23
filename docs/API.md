# API

OpenAPI: `GET /api/v1/openapi.json` (interactive docs at `/api/v1/docs` outside production).

## Conventions
- REST under `/api/v1`, JSON, `snake_case`, timestamps ISO-8601 UTC.
- Pagination: cursor based, `{ "items": [...], "next_cursor": "..." | null }`.
- Errors: `{"error": {"code": "STABLE_CODE", "message": "Human text", "request_id": "…", "details": …}}`.
- Every response carries `X-Request-ID`. A client may send its own (8–64 chars of `A–Z a–z 0–9 . _ -`); anything else is replaced.
- `Idempotency-Key` header on upload completion, payments, orders and party join (from their increments).
- WebSocket messages: `{type, channel, ...}`, under 1 KB.

## Error codes in use
| Code | Status | Meaning |
| --- | --- | --- |
| `BAD_REQUEST` | 400 | Malformed request |
| `UNAUTHENTICATED` | 401 | No valid session |
| `FORBIDDEN` | 403 | Authenticated but not allowed |
| `NOT_FOUND` | 404 | Unknown route or resource |
| `METHOD_NOT_ALLOWED` | 405 | Wrong HTTP method |
| `VALIDATION_ERROR` | 422 | Input failed validation; `details` lists `{loc, msg, type}` |
| `RATE_LIMITED` | 429 | Too many requests |
| `SERVICE_UNAVAILABLE` | 503 | Dependency down |
| `INTERNAL_ERROR` | 500 | Unexpected failure (no internals exposed) |

| `TITLE_NOT_FOUND` | 404 | No title with that id or slug |
| `INVALID_CURSOR` | 400 | The pagination cursor is malformed or stale |
| `GUEST_NOT_ALLOWED` | 401 | A guest asked to play a title whose licence does not allow guest playback |
| `EPISODE_NOT_FOUND` | 404 | No such episode on that title (or an episode asked of a movie) |
| `SUBTITLE_LANGUAGE_UNAVAILABLE` | 422 | Subtitles cannot be translated into that language |

Domain codes (e.g. `TITLE_NOT_AVAILABLE_IN_REGION`, `PARTY_CODE_INVALID`, `GUEST_NOT_ALLOWED`) are added with their modules.

## Endpoints

### `GET /api/v1/health/live`
Process is up. Always 200 while the process serves requests.
```json
{"status": "ok", "service": "Afterglow", "environment": "development"}
```

### `GET /api/v1/health/ready`
Dependencies reachable. 200 when Postgres and Redis answer within `HEALTH_CHECK_TIMEOUT` seconds, else 503. The worker is reported, not required.
```json
{"status": "ok", "checks": {"database": "ok", "redis": "ok", "worker": "ok"}}
```
`database`, `redis`: `ok | down`. `worker`: `ok | stale | missing | unknown`.

### `GET /metrics`
Prometheus exposition (`afterglow_http_requests_total`, `afterglow_http_request_duration_seconds`). Internal only; see RUNBOOK.

## Catalogue contract (served by the mock API since Increment 3; backend in Increment 5)

Types: `frontend/lib/api/types.ts`. Handlers: `frontend/mocks/handlers.ts`. `:id` accepts a title id (`ttl_…`) or slug.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/home` | `HomeFeed` | Hero (3), Top 10 for the viewer's country, live Moments, curated rows |
| `GET /api/v1/catalogue/facets` | `Facets` | Genres, countries, languages, moods and years for filter chips |
| `GET /api/v1/titles` | `Page<TitleSummary>` | Filters: `kind`, `genre`, `country`, `language`, `mood`, `subtitles`, `year_from`, `year_to`, `min_rating` (0–5), `max_runtime` (1–600 min). `sort`: `popular` (default), `newest`, `rating`, `title`. `limit` 1–50. `ids` (comma-separated) returns those titles in the caller's order. Cursor pagination |
| `GET /api/v1/titles/:id` | `TitleDetail` | Adds tagline, cast, crew, seasons and episodes, reaction heat (48 bins) and peaks, the public trailer (HLS sources), availability. 404 `TITLE_NOT_FOUND` |
| `GET /api/v1/titles/:id/similar` | `TitleSummary[]` | "More like this" |
| `GET /api/v1/titles/:id/reviews` | `Review[]` | Reviews carry a `spoiler` flag |
| `GET /api/v1/search?q=&limit=` | `SearchResults` | Typo-tolerant hits across titles, people, genres and moods; `close_matches` is true when fuzzy matches were included |
| `GET /api/v1/search/popular` | `string[]` | Popular searches |
| `GET /api/v1/people/:slug/titles` | `TitleSummary[]` | Titles a person is credited on |

Invalid parameters return 422 `VALIDATION_ERROR`; a bad cursor returns 400 `INVALID_CURSOR`.

## Playback contract (mock since slice 3b; backend in Increment 8)

The API authorizes; video comes from the CDN through short-lived signed URLs, never through the API (D-038).

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/playback/:id?episode_id=` | `PlaybackSession` | Sources per codec (`h264`, `av1`) with RFC 6381 codecs, `expires_at`, measured renditions (`average_bps`, `peak_bps`), markers (`intro`, `recap`, `credits_start`), thumbnail sprite, subtitle tracks (`official` / `reviewed` / `auto`), `translatable_languages`, audio tracks, `episode` and `next_episode`. Series default to the first episode. 401 `GUEST_NOT_ALLOWED`, 404 `TITLE_NOT_FOUND` / `EPISODE_NOT_FOUND` |
| `GET /api/v1/playback/:id/subtitles/:lang` | `SubtitleTranslation` | Starts or reports an on-demand translation: `preparing` with `retry_after_sec`, then `ready` with the track. Ready translations are listed in every later session. 422 `SUBTITLE_LANGUAGE_UNAVAILABLE` |
