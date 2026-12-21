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
