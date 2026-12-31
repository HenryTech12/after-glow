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

| Code                  | Status | Meaning                                                     |
| --------------------- | ------ | ----------------------------------------------------------- |
| `BAD_REQUEST`         | 400    | Malformed request                                           |
| `UNAUTHENTICATED`     | 401    | No valid session                                            |
| `FORBIDDEN`           | 403    | Authenticated but not allowed                               |
| `NOT_FOUND`           | 404    | Unknown route or resource                                   |
| `METHOD_NOT_ALLOWED`  | 405    | Wrong HTTP method                                           |
| `VALIDATION_ERROR`    | 422    | Input failed validation; `details` lists `{loc, msg, type}` |
| `RATE_LIMITED`        | 429    | Too many requests                                           |
| `SERVICE_UNAVAILABLE` | 503    | Dependency down                                             |
| `INTERNAL_ERROR`      | 500    | Unexpected failure (no internals exposed)                   |

| `TITLE_NOT_FOUND` | 404 | No title with that id or slug |
| `INVALID_CURSOR` | 400 | The pagination cursor is malformed or stale |
| `GUEST_NOT_ALLOWED` | 401 | A guest asked to play a title whose licence does not allow guest playback |
| `EPISODE_NOT_FOUND` | 404 | No such episode on that title (or an episode asked of a movie) |
| `SUBTITLE_LANGUAGE_UNAVAILABLE` | 422 | Subtitles cannot be translated into that language |
| `PROFILE_REQUIRED` | 409 | Signed in, but no profile chosen yet |
| `TITLE_AGE_RESTRICTED` | 403 | A title page or playback above the profile's limit, using the viewer's territory's rating (D-067, D-075) |
| `TITLE_NOT_AVAILABLE_IN_REGION` | 403 | The title's licence does not cover the viewer's territory |
| `REQUEST_ALREADY_AVAILABLE` | 409 | A requested film is already watchable for this viewer; `details: {slug, title}` (D-092) |
| `REQUEST_NOT_ALLOWED` | 403 | A requested title is above the profile's age limit (D-092) |
| `REQUEST_FILTERED` | 422 | A request's name or note has a link or a blocked word (D-092) |
| `REQUEST_NOT_FOUND` | 404 | Not one of this account's requests (D-092) |
| `REQUEST_GROUP_NOT_FOUND` | 404 | No requests for that demand key (Studio, D-092) |
| `APPLICATION_PENDING` | 409 | This account already has an application being read (D-101) |
| `APPLICATION_NOT_FOUND` | 404 | No such producer application, or not this account's (D-101) |
| `ALREADY_CREATOR` | 409 | The account can already submit films (D-101) |
| `AGREEMENT_REQUIRED` | 422 | A producer's title goes to review only with its current licence accepted (D-102) |
| `AGREEMENT_CHANGED` | 409 | The licence text or its revenue terms changed since they were shown: read them again (D-102, D-105) |
| `STILL_TOO_LARGE` | 422 | An episode still over 10 MB (D-104) |
| `STILL_NO_FRAME` | 422 | The episode's cut has no poster frames yet (D-104) |
| `STILL_NOT_UPLOADED` | 422 | The uploaded picture is not in storage (D-104) |
| `RIGHTS_INVALID` / `VIDEO_NOT_READY` | 422 | Publishing without a complete licence record / without a processed video |
| `EMAIL_TAKEN` | 409 | Mock only, before D-066; sign-up now answers the same for taken and new emails |
| `INVALID_CREDENTIALS` | 401 | Email and password do not match (same answer for unknown emails) |
| `TOKEN_INVALID` | 400 | A verify or reset link expired or was used |
| `PROFILE_LIMIT` / `LAST_PROFILE` | 409 | More than 5 profiles / deleting the only profile |
| `PROFILE_NOT_FOUND` | 404 | No such profile on this account |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | A request that needs an `Idempotency-Key` header came without one |
| `NO_PASSWORD` | 409 | A password change on an account that signs in with Google only |
| `SUBTITLES_CHANGED` / `SUBTITLES_BUSY` | 409 | A subtitle save made on an older version / while the track is transcribed (D-073) |
| `SUBTITLES_NOT_DRAFT` / `SUBTITLES_NOT_READY` / `SUBTITLES_NOT_FAILED` | 409 | Approve, withdraw or retry on a track in another state |
| `SUBTITLES_AUTO` / `SUBTITLES_NO_VIDEO` | 409 | Deleting an auto track / uploading subtitles before the film |
| `SUBTITLES_NOT_FOUND` | 404 | No such subtitle track on this title |
| `STREAM_LIMIT` | 409 | The account already plays `PLAYBACK_STREAM_LIMIT` streams; the message names them (D-075) |
| `DRM_REQUIRED` | 403 | The title needs DRM, which the web app does not play yet (Android app later) |
| `EMAIL_NOT_VERIFIED` | 403 | Playback before the account's email is confirmed |
| `ACCOUNT_CLOSING` | 403 | The account is set to be deleted |
| `VIDEO_NOT_READY` | 409 | Playback of a title or episode with no published cut |
| `PLAYBACK_SESSION_NOT_FOUND` | 404 | A heartbeat or end for a session that has ended or is not this player's |
| `EPISODE_NOT_RELEASED` | 409 | Playback of a scheduled episode before its time; `details.releases_at` is when it comes out (D-079) |
| `UPLOAD_EPISODE` | 422 | An upload for a series without an episode, for a movie with one, or naming another title's episode (D-079) |

Domain codes (e.g. `TITLE_NOT_AVAILABLE_IN_REGION`, `PARTY_CODE_INVALID`, `GUEST_NOT_ALLOWED`) are added with their modules.

## Endpoints

### `GET /api/v1/health/live`

Process is up. Always 200 while the process serves requests.

```json
{ "status": "ok", "service": "Afterglow", "environment": "development" }
```

### `GET /api/v1/health/ready`

Dependencies reachable. 200 when Postgres and Redis answer within `HEALTH_CHECK_TIMEOUT` seconds, else 503. The worker is reported, not required.

```json
{
  "status": "ok",
  "checks": { "database": "ok", "redis": "ok", "worker": "ok" }
}
```

`database`, `redis`: `ok | down`. `worker`: `ok | stale | missing | unknown`.

### `GET /metrics`

Prometheus exposition (`afterglow_http_requests_total`, `afterglow_http_request_duration_seconds`). Internal only; see RUNBOOK.

## Catalogue (live since Increment 5; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS`, D-067)

Types: `frontend/lib/api/types.ts`. Handlers: `frontend/mocks/handlers.ts`. `:id` accepts a title id (`ttl_…`) or slug.

| Endpoint                          | Returns              | Notes                                                                                                                                                                                                                                                                                                      |
| --------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/home`                | `HomeFeed`           | Hero (3), Top 10 for the viewer's country, live Moments, curated rows                                                                                                                                                                                                                                      |
| `GET /api/v1/catalogue/facets`    | `Facets`             | Genres, countries, languages, moods and years for filter chips                                                                                                                                                                                                                                             |
| `GET /api/v1/catalogue/scope`     | `RenderScope`        | `{territory, age_ceiling, signed_in, version}` for the web server's render cache (D-069); `version` changes with every catalogue change and licence boundary, null without Redis |
| `GET /api/v1/titles`              | `Page<TitleSummary>` | Filters: `kind`, `genre`, `country`, `language`, `mood`, `subtitles`, `year_from`, `year_to`, `min_rating` (0–5), `max_runtime` (1–600 min). `sort`: `popular` (default), `newest`, `rating`, `title`. `limit` 1–50. `ids` (comma-separated) returns those titles in the caller's order. Cursor pagination |
| `GET /api/v1/titles/:id`          | `TitleDetail`        | Adds tagline, cast, crew, seasons and episodes, reaction heat (48 bins) and peaks, the public trailer (HLS sources), availability. 404 `TITLE_NOT_FOUND`                                                                                                                                                   |
| `GET /api/v1/titles/:id/similar`  | `TitleSummary[]`     | "More like this"                                                                                                                                                                                                                                                                                           |
| `GET /api/v1/titles/:id/reviews`  | `Review[]`           | Reviews carry a `spoiler` flag                                                                                                                                                                                                                                                                             |
| `GET /api/v1/search?q=&limit=`    | `SearchResults`      | Typo-tolerant hits across titles, people, genres and moods; `close_matches` is true when fuzzy matches were included                                                                                                                                                                                       |
| `GET /api/v1/search/popular`      | `string[]`           | Popular searches                                                                                                                                                                                                                                                                                           |
| `GET /api/v1/people/:slug/titles` | `TitleSummary[]`     | Titles a person is credited on                                                                                                                                                                                                                                                                             |

Invalid parameters return 422 `VALIDATION_ERROR`; a bad cursor returns 400 `INVALID_CURSOR`.

Episodes (D-079): a series lists the episodes that are out and those scheduled, never drafts. An episode not out yet carries `releases_at` (ISO-8601 UTC) and cannot be played; a season with no listed episode is left out. The catalogue's cache version moves at each scheduled episode's time, as it does for scheduled titles.

Every answer applies the availability rule of D-067: published (or scheduled and due), a complete licence record, inside the licence window, the viewer's territory, and the profile's age limit using the rating in that territory. A title page answers 404 `TITLE_NOT_FOUND` for titles that are not out, 403 `TITLE_NOT_AVAILABLE_IN_REGION` outside its territories, and 403 `TITLE_AGE_RESTRICTED` above the profile's limit. `availability` adds `drm_required`. Answers are `Cache-Control: private, no-store`; the server caches them in Redis per territory and age limit. Search is limited to 60 requests a minute per IP. With a valid `X-Afterglow-Render-Key`, the web server may name the viewer's country (`X-Afterglow-Viewer-Country`), IP (`-IP`) and age ceiling (`-Max-Age`, a number or `none`); without the key these headers are ignored (D-067, D-069). Reviews stay on the mock until Increment 11.

## Playback (live since Increment 8, D-075; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=playback`)

The API authorises; video comes from the media edge with a path token, never through the API. Media URLs are `{MEDIA_PUBLIC_URL}/m/{token}/titles/{title}/{asset}/{file}`; playlists are relative, so every segment carries its playlist's token.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `POST /api/v1/playback/{id or slug}` body `{episode_id?, engine: "mse" \| "native"}` | `PlaybackSession` | CSRF; 30 a minute. `session_id`, `session_key` (proves heartbeats and the end; keep it in memory), `token`, `expires_at`, `heartbeat_sec`; `sources` per codec (`h264`, `av1` once its ladder is complete) with RFC 6381 codecs; `renditions` (`average_bps`/`peak_bps` = video + its audio group); `markers`; `thumbnails` (sprite sheets, tokenised); `poster_url`; `subtitles` (ready only: `official` uploads, `reviewed` auto tracks); `translatable_languages` (empty: no provider yet); `audio_tracks`; `resume_position_sec` (this profile, any device; movies); `preferences.subtitle_language`; `episode`, `next_episode`. `Cache-Control: no-store`. Errors below |
| `POST /api/v1/playback/sessions/{session_id}/heartbeat` body `{key, position_sec, playing, qoe?}` | `{token, expires_at, heartbeat_sec, holds_screen}` | No CSRF (the key is the proof); 20 a minute per session. Authorises again and holds the stream slot. Paused (`playing: false`) for `PLAYBACK_PAUSED_RELEASE_SECONDS` (20 min), the slot is given back and `holds_screen` is false; the next heartbeat with `playing: true` claims one again, or answers 409 `STREAM_LIMIT` and ends the session (D-076). 404 `PLAYBACK_SESSION_NOT_FOUND` once ended; a refusal ends the session and answers its code |
| `POST /api/v1/playback/sessions/{session_id}/end` body `{key, qoe?}` | 204 | Sent as a beacon as the page goes: JSON as `application/json` or `text/plain` (no preflight). Frees the slot at once |
| `PUT /api/v1/me/playback-preferences` body `{subtitle_language}` | `{subtitle_language}` | A BCP 47 tag or `off`, saved on the profile; every device's default |
| `GET /api/v1/playback/:id/subtitles/:lang` | `SubtitleTranslation` | Mock only (on-demand translation, after Increment 8) |

Series (D-079): `episode_id` names the episode; without one, the first episode that is out plays. A draft episode is 404 `EPISODE_NOT_FOUND`; a scheduled one is 409 `EPISODE_NOT_RELEASED` with `details.releases_at`; an episode out with no cut yet is 409 `VIDEO_NOT_READY`. The session plays that episode's own cut, with its own markers and duration, resumes from that episode's progress, and offers `next_episode` only when the next one is out with a cut. A heartbeat re-checks the episode: one set back to draft stops at the next beat.

`qoe` batch: `{seq, codec, startup_ms, start_height, max_height, played_sec, rebuffer_sec, rebuffer_count, bits, errors: [{at_sec, code, fatal}]}`, deltas since the last batch, idempotent by `seq`.

The edge answers 403 `MEDIA_TOKEN_INVALID` / `MEDIA_TOKEN_EXPIRED` / `MEDIA_TOKEN_SCOPE`, 404 `NOT_FOUND` for a missing object or a type it does not serve, 405 for methods other than GET, HEAD and OPTIONS, 206 for ranges.

## Accounts contract (mock since the auth slice; backend in Increment 4)

The live API keeps the session in an httpOnly cookie; the client sends `credentials: 'include'` and never holds a token. Rules: D-039.

| Endpoint                                                                                             | Returns                               | Notes                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/session`                                                                           | `SessionInfo`                         | `{user, profile, profiles_count}`; `user` is null for a guest                                                 |
| `POST /api/v1/auth/signup`                                                                           | 202 `{status, email}`                 | `{email, password, display_name, next?}`: `check_email` for new and taken emails alike (D-066); 422           |
| `POST /api/v1/auth/login`                                                                            | `SessionInfo`                         | `{email, password, challenge?}`; 401 / 403 `CHALLENGE_REQUIRED` / 429 slowdown (D-066)                        |
| `POST /api/v1/auth/logout`                                                                           | 204                                   |                                                                                                               |
| `GET /api/v1/auth/google/start?next=`                                                                | redirect                              | Live only (Increment 4). Mock mode: `POST /api/v1/auth/google/mock` `{email, name}`                           |
| `POST /api/v1/auth/verify`                                                                           | `SessionInfo`                         | `{token}`; a sign-up link creates the account and signs in; 400 `TOKEN_INVALID`                               |
| `POST /api/v1/auth/restore`                                                                          | 204                                   | `{token}` from the deletion email: keeps the account (D-066)                                                  |
| `POST /api/v1/auth/verify/resend`                                                                    | 204                                   | Needs a session                                                                                               |
| `POST /api/v1/auth/password/forgot`                                                                  | 204                                   | `{email}`; always 204                                                                                         |
| `POST /api/v1/auth/password/reset`                                                                   | 204                                   | `{token, password}`; signs out every session                                                                  |
| `GET/POST /api/v1/profiles`, `PATCH/DELETE /api/v1/profiles/:id`, `POST /api/v1/profiles/:id/select` | `Profile` / `{items}` / `SessionInfo` | `{name, avatar, kids, data_mode, preferences, onboarded}`; kids profiles get `max_age` 10                     |
| `GET /api/v1/me/library`                                                                             | `Library`                             | `{watchlist, progress}` of the chosen profile                                                                 |
| `PUT /api/v1/me/watchlist`, `PUT /api/v1/me/progress`, `DELETE /api/v1/me/progress/:title_id`        | `Library`                             |                                                                                                               |
| `POST /api/v1/me/merge-guest`                                                                        | `Library`                             | Guest library; `Idempotency-Key` required; lossless and idempotent                                            |
| `GET /api/v1/dev/outbox?email=`                                                                      | `{items}`                             | **Mock mode only**: the emails a preview account would have received                                          |

## Watch parties and notifications (live since Increment 10, D-080, D-081; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=parties`)

Every endpoint needs a signed-in account with a chosen profile. Guests get 401 `UNAUTHENTICATED`, and an account without a profile gets 403 `PROFILE_REQUIRED`. Writes need CSRF. Responses are `Cache-Control: no-store`. Party, member and person ids are opaque. A party someone is not part of answers 404 `PARTY_NOT_FOUND`, whether or not it exists.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/parties?tab=invites\|live\|upcoming\|hosting\|past` | `{items: Party[]}` | Only parties you host, joined, were invited to or asked to join. On the Invites tab, `request: true` marks a Party request (from someone you don't follow, D-083); requests are left out while your `party_requests` setting is off or `who_can_invite` is `nobody` |
| `GET /api/v1/parties/home` | `{live, invite}` | Home's "Live now" row and invite banner (never a Party request) |
| `GET /api/v1/parties/people` | `{items: Person[]}` | People you can invite by name: accounts you've been in a party with (blocked either way left out) |
| `POST /api/v1/parties` | `Party` 201 | `{title_id, episode_id?, starts_at?, max_members?, people[], emails[] (≤10), household}`. `starts_at` empty means now. The code is made by the server and shown to the host only. 403 `PARTY_KIDS_CANNOT_HOST`, `INVITE_NOT_ALLOWED`; 429 `PARTY_LIMIT` (20 an hour) |
| `POST /api/v1/parties/join` | `{party, status: joined\|pending}` | `{code}` plus an `Idempotency-Key` header (400 `IDEMPOTENCY_KEY_REQUIRED`; a repeat returns the first answer). 404 `PARTY_CODE_INVALID` for any wrong, expired, regenerated or ended code; 429 `PARTY_CODE_LOCKED` after 5 wrong codes (10 min) or 200 tries per IP in 10 min (`PARTY_CODE_IP_ATTEMPTS`); 403 `PARTY_LOCKED`; 409 `PARTY_FULL`. `pending` means the host approves code joins |
| `GET /api/v1/parties/{id}` | `Party` | Includes `me` (your member id), `eligible` / `ineligible_reason` for this viewer, and `call {available, reason, video_slots}` |
| `PATCH /api/v1/parties/{id}` | `Party` | Host: `locked`, `approve_code_joins`, `shared_control`, `starts_at` |
| `POST /parties/{id}/invite` | `Party` | Host only: `{people[], emails[], household}`, the same rules as create (403 `PARTY_HOST_ONLY`). 60 an hour |
| `POST /parties/{id}/accept` · `/decline` · `PUT /reminder` · `POST /leave` | `Party` · 204 | Invitee and member actions; also answer a Party request (Ignore is `/decline`: the host isn't told). 409 `INVITE_CLOSED`; a locked party refuses accept with 403 `PARTY_LOCKED`. A host who leaves hands the role on, or ends the party |
| `POST /parties/{id}/code` · `/transfer` · `/cancel` · `/end` · `/watch-again` | `Party` | Host actions: a new code (the old one dies at once); `{member_id}` for transfer; 403 `PARTY_HOST_ONLY`; 409 `PARTY_STARTED` / `PARTY_NOT_LIVE` / `PARTY_ENDED` / `PARTY_CANCELLED` |
| `DELETE /parties/{id}/members/{member}` · `PUT …/mute` · `POST /requests/{member}/approve\|deny` | `Party` | Host only: remove (also from the call), chat mute, answer code-join requests |
| `PUT /api/v1/parties/{id}/playback` | `PartyPlayback` | `{position_sec, playing}`, from the host, or anyone with shared control; published as `sync`. 120 a minute |
| `GET/POST /api/v1/parties/{id}/messages` | `{items}` / `PartyMessage` 201 | `{text ≤ 500, reply_to?}`; the Movie Circles filters and blocked words (422 `COMMENT_FILTERED` / `COMMENT_DUPLICATE`), 429 `SLOW_MODE` (2 s) / `RATE_LIMITED` (20 a minute), 403 `PARTY_MUTED`, `PARTY_NOT_JOINED`, `CHAT_PAUSED` (a moderator's posting pause, `details.until`; D-084) |
| `DELETE …/messages/{msg}` · `POST …/messages/{msg}/report` · `POST …/messages/{msg}/block-author` | 204 · 204 · `BlockedPerson` | Delete: the author or the host. Report `{reason: abuse\|spam\|spoiler\|other, note?}`, held (hidden for everyone) after `PARTY_REPORT_HOLD` (2) reporters until a moderator decides in Studio (D-084), 20 an hour. Block uses the shared block list (30 an hour) |
| `POST /api/v1/parties/{id}/reactions` | 204 | `{emoji}` from the six reactions; 60 a minute |
| `POST /parties/{id}/call/token` | `{url, token, room, identity, can_video}` | Members in the room only; 403 `CALL_NOT_FOR_KIDS`; 503 `CALL_OFF` / `CALL_UNAVAILABLE`. The token allows the microphone, and the camera only while you hold a slot. 30 per 5 minutes |
| `PUT /parties/{id}/call/camera` | `{on}` | `{on}` claims or gives back a camera slot; 409 `CALL_VIDEO_FULL` (`details.video_slots`) |
| `POST /parties/{id}/call/mute` · `/call/mute-all` | `{muted}` | Host: `{member_id, track: audio\|video}`; mute-all mutes every microphone but the host's |
| `GET /api/v1/notifications` · `GET /notifications/unread` · `POST /notifications/read` | `{items, unread}` · `{unread}` · 204 | `{ids?}`; no ids marks all read (opening the list reads nothing, D-146). One notice per key (invite, Party request (in-app only, never emailed), reminder 10 min ahead, live, changed, cancelled, `group_posts` per group with its `count`). `actionable` is true on an open invite or request |

Realtime channel `party:{id}`, for members in the room only (others get `error` `CHANNEL_REFUSED` or `PARTY_NOT_FOUND`). On subscribe the server sends `sync` (the current playback plus `server_time`) and `presence`. Later events: `sync {playback, by, server_time}`, `chat {message}`, `chat_removed {id}`, `reaction {emoji}`, `typing {by, name}`, `presence {online}` and `party` (the party changed: reload it). The client may send `typing`. A `ping` with `t` (client ms) and `channel` set to the party gets back `pong {t, server, channel}`, the clock sample for drift correction. Data Saver (`rate: "low"`) leaves out reactions and typing, never sync or chat.

## Movie Circles (live since Increment 9, D-077; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=circles`) and clips (mock, D-043)

Every read and write checks the title's availability for the viewer (territory, licence window, age rating) and the profile's circles switch (403 `CIRCLES_OFF`). Writes need a signed-in, verified account with a profile (CSRF); guests read only. Responses are `Cache-Control: no-store`.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/circles/{title}?from=&to=&thread=scene\|after_credits&episode_id=&all=&finished=` | `CircleWindow` | At most a 5-minute window (`to - from ≤ 300`, 200 items), never past `to`; `hidden_after`, `viewers`, `reactions`, `top_ids`, `finished`, `last_event_id` (subscribe from it). `all=true` and `thread=after_credits` need the viewer finished (progress ≥ 90 % or `finished=true`): otherwise 403 `CIRCLE_LOCKED`. Held, hidden and blocked authors' comments are left out (held ones stay visible to their author). 120 a minute |
| `GET /api/v1/circles/{title}/events?since=&at=` | `{events: [{id, event}], last_event_id, gap, viewers}` | The polling fallback: events after `since`, filtered like live delivery. `gap: true` means the backlog was trimmed past `since`: reload the window. 30 a minute |
| `POST /api/v1/circles/{title}/comments` | `CircleComment` 201 | `{text ≤ 400, movie_time_sec, spoiler, thread, episode_id}`; visibility from the privacy setting. 422 `COMMENT_FILTERED` / `COMMENT_DUPLICATE`; 429 `SLOW_MODE` (`details.retry_after_sec`) / `RATE_LIMITED` (the hourly limit); 403 `CIRCLE_BANNED` (`details.until`), `EMAIL_NOT_VERIFIED`, `PROFILE_REQUIRED` |
| `PUT/DELETE /api/v1/circles/comments/{id}/like` · `DELETE /circles/comments/{id}` | `{likes, liked}` · 204 | Delete: own comments only; sends `removed` live |
| `POST /api/v1/circles/comments/{id}/report` | 204 | `{reason: spoiler\|abuse\|spam\|other, note?}`; counted once per reporter (a repeat answers 204 and changes nothing); not your own (422 `VALIDATION_ERROR`); held after `CIRCLE_REPORT_HOLD` reporters. 20 an hour |
| `POST /api/v1/circles/comments/{id}/block-author` | `BlockedPerson` | Hides all their comments from you. 30 an hour |
| `GET /api/v1/me/blocks` · `DELETE /api/v1/me/blocks/{id}` | `{items: BlockedPerson[]}` · 204 | `{id, name, blocked_at}`: the label you saw, never an account id |
| `POST /api/v1/circles/{title}/reactions` | 204 | `{counts: {emoji: n}, at_sec, episode_id?}` batched; 40 a minute |
| `GET /api/v1/studio/moderation/comments?state=open\|held\|hidden` | `{items: CircleQueueItem[]}` | Moderator or admin. Title, film time, text, author display name and opaque ref, report reasons and counts, notes |
| `POST /api/v1/studio/moderation/comments/{id}` | `CircleQueueItem` | `{action: hide\|restore\|dismiss, note?}`; audit-logged; hide sends `removed` live |
| `GET /api/v1/studio/moderation/party-messages?state=open\|held\|hidden` | `{items: PartyQueueItem[]}` | Moderator or admin (D-084). Only reported party chat: the film's title, text, author display name and opaque ref, report reasons and counts, notes, `party_id`. Never the rest of the chat or the room's members |
| `POST /api/v1/studio/moderation/party-messages/{id}` | `PartyQueueItem` | `{action: hide\|restore\|dismiss, note?}`; 404 `MESSAGE_NOT_FOUND` for a message nobody reported; audit-logged (`party.message.*`); hide sends `chat_removed` live |
| `GET/POST /api/v1/studio/moderation/bans` · `DELETE /studio/moderation/bans/{id}` | `{items: CircleBan[]}` · `CircleBan` · 204 | Pause the author of `comment_id` (a circle comment, or a reported party message) for `days` (1–365) with a `reason`. The pause covers Movie Circles and party chat; audit-logged |
| `GET /api/v1/studio/moderation/blocked-words` | `{items: BlockedWord[]}` | Moderator or admin. Every word or phrase refused in comments: `source` `built_in` and `configured` (`CIRCLE_BLOCKED_WORDS`; fixed) first, then `starter` and `studio` rows with `language`, `added_by` (display name) and `created_at` |
| `POST /api/v1/studio/moderation/blocked-words` | `BlockedWord` (201) | `{word ≤ 60, language: ""\|2–3 letter code}`; stored normalised; 409 `BLOCKED_WORD_EXISTS`; 422 `VALIDATION_ERROR` (fewer than 2 letters); audit `circle.blocked_word.added`; applies to the next comment on every API process |
| `POST /api/v1/studio/moderation/blocked-words/test` | `{refused, code, message, matches}` | `{text ≤ 500, word?}`: runs the comment filter on sample text, with `word` tried as if it were on the list. Changes nothing, not audit-logged |
| `DELETE /api/v1/studio/moderation/blocked-words/{word}` | 204 | Starter or Studio rows only: 409 `BLOCKED_WORD_FIXED` for built-in and configured words, 404 `BLOCKED_WORD_NOT_FOUND`; audit `circle.blocked_word.removed` |
| `POST /api/v1/clips` | `Clip` | Mock. `{title_id, episode_id, start_sec, end_sec, caption}`; `CLIPS_NOT_ALLOWED` 403, `CLIP_TOO_LONG` / `CLIP_TOO_SHORT` / `CLIP_TOO_LATE` 422 |
| `GET /api/v1/clips/{id}` (public) · `GET /clips/mine` · `DELETE /clips/{id}` | `Clip` · `{items}` · 204 | Mock |

### Realtime: `GET /api/v1/ws` (WebSocket)

The session cookie identifies the viewer (or none: a guest). The Origin must be a CORS origin or `PUBLIC_WEB_URL`. Each frame is ≤ 1 KB; at most 40 client frames per 10 s and 4 channels per socket.

Open sockets are capped per signed-in account (`REALTIME_CONNECTIONS_PER_ACCOUNT`, 5) and, for guests, per network address (`REALTIME_GUEST_CONNECTIONS_PER_IP`, 10), counted across API processes. A socket over the cap is accepted, sent `{type:"error", code, message, limit}` with `code` `CONNECTION_LIMIT_ACCOUNT` or `CONNECTION_LIMIT_IP`, and closed with code **4429** (reason: the code). The web client then polls at once and tries a socket again a minute later. A closed socket frees its place at once; one from a crashed process lapses within 90 s.

- Client → server:
  - `{type:"subscribe", channel:"circle:{title}", since?, at, rate?:"low"}`
  - `{type:"unsubscribe", channel}`
  - `{type:"position", channel, at}`
  - `{type:"ping"}`
- Server → client: every stored event carries `id` (a Redis Stream id).
  - `comment {comment}`
  - `removed {comment_id}`
  - `reactions {counts}` (every `REALTIME_REACTION_FLUSH_MS`)
  - `presence {viewers}` (every 15 s)
  - `batch {events}` (with `rate:"low"`, every 15 s)
  - `resync` (the backlog was trimmed: reload)
  - `error {channel, code}` (`CHANNEL_REFUSED` for an unknown or malformed channel; otherwise the HTTP read's code, such as `CIRCLES_OFF` or the availability codes)
  - `pong`

  Comments more than 30 s past the viewer's `at`, and comments by people they blocked, are not sent. A socket that cannot keep up is closed with 1013 and backfills on reconnect.

## Playback (live since Increment 8, D-075; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=playback`)

The API authorises; video comes from the media edge with a path token, never through the API. Media URLs are `{MEDIA_PUBLIC_URL}/m/{token}/titles/{title}/{asset}/{file}`; playlists are relative, so every segment carries its playlist's token.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `POST /api/v1/playback/{id or slug}` body `{episode_id?, engine: "mse" \| "native"}` | `PlaybackSession` | CSRF; 30 a minute. `session_id`, `session_key` (proves heartbeats and the end; keep it in memory), `token`, `expires_at`, `heartbeat_sec`; `sources` per codec (`h264`, `av1` once its ladder is complete) with RFC 6381 codecs; `renditions` (`average_bps`/`peak_bps` = video + its audio group); `markers`; `thumbnails` (sprite sheets, tokenised); `poster_url`; `subtitles` (ready only: `official` uploads, `reviewed` auto tracks); `translatable_languages` (empty: no provider yet); `audio_tracks`; `resume_position_sec` (this profile, any device; movies); `preferences.subtitle_language`; `episode`, `next_episode`. `Cache-Control: no-store`. Errors below |
| `POST /api/v1/playback/sessions/{session_id}/heartbeat` body `{key, position_sec, playing, qoe?}` | `{token, expires_at, heartbeat_sec, holds_screen}` | No CSRF (the key is the proof); 20 a minute per session. Authorises again and holds the stream slot. Paused (`playing: false`) for `PLAYBACK_PAUSED_RELEASE_SECONDS` (20 min), the slot is given back and `holds_screen` is false; the next heartbeat with `playing: true` claims one again, or answers 409 `STREAM_LIMIT` and ends the session (D-076). 404 `PLAYBACK_SESSION_NOT_FOUND` once ended; a refusal ends the session and answers its code |
| `POST /api/v1/playback/sessions/{session_id}/end` body `{key, qoe?}` | 204 | Sent as a beacon as the page goes: JSON as `application/json` or `text/plain` (no preflight). Frees the slot at once |
| `PUT /api/v1/me/playback-preferences` body `{subtitle_language}` | `{subtitle_language}` | A BCP 47 tag or `off`, saved on the profile; every device's default |
| `GET /api/v1/playback/:id/subtitles/:lang` | `SubtitleTranslation` | Mock only (on-demand translation, after Increment 8) |

`qoe` batch: `{seq, codec, startup_ms, start_height, max_height, played_sec, rebuffer_sec, rebuffer_count, bits, errors: [{at_sec, code, fatal}]}`, deltas since the last batch, idempotent by `seq`.

The edge answers 403 `MEDIA_TOKEN_INVALID` / `MEDIA_TOKEN_EXPIRED` / `MEDIA_TOKEN_SCOPE`, 404 `NOT_FOUND` for a missing object or a type it does not serve, 405 for methods other than GET, HEAD and OPTIONS, 206 for ranges.

## Accounts contract (mock since the auth slice; backend in Increment 4)

The live API keeps the session in an httpOnly cookie; the client sends `credentials: 'include'` and never holds a token. Rules: D-039.

| Endpoint                                                                                             | Returns                               | Notes                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/session`                                                                           | `SessionInfo`                         | `{user, profile, profiles_count}`; `user` is null for a guest                                                 |
| `POST /api/v1/auth/signup`                                                                           | 202 `{status, email}`                 | `{email, password, display_name, next?}`: `check_email` for new and taken emails alike (D-066); 422           |
| `POST /api/v1/auth/login`                                                                            | `SessionInfo`                         | `{email, password, challenge?}`; 401 / 403 `CHALLENGE_REQUIRED` / 429 slowdown (D-066)                        |
| `POST /api/v1/auth/logout`                                                                           | 204                                   |                                                                                                               |
| `GET /api/v1/auth/google/start?next=`                                                                | redirect                              | Live only (Increment 4). Mock mode: `POST /api/v1/auth/google/mock` `{email, name}`                           |
| `POST /api/v1/auth/verify`                                                                           | `SessionInfo`                         | `{token}`; a sign-up link creates the account and signs in; 400 `TOKEN_INVALID`                               |
| `POST /api/v1/auth/restore`                                                                          | 204                                   | `{token}` from the deletion email: keeps the account (D-066)                                                  |
| `POST /api/v1/auth/verify/resend`                                                                    | 204                                   | Needs a session                                                                                               |
| `POST /api/v1/auth/password/forgot`                                                                  | 204                                   | `{email}`; always 204                                                                                         |
| `POST /api/v1/auth/password/reset`                                                                   | 204                                   | `{token, password}`; signs out every session                                                                  |
| `GET/POST /api/v1/profiles`, `PATCH/DELETE /api/v1/profiles/:id`, `POST /api/v1/profiles/:id/select` | `Profile` / `{items}` / `SessionInfo` | `{name, avatar, kids, data_mode, preferences, onboarded}`; kids profiles get `max_age` 10                     |
| `GET /api/v1/me/library`                                                                             | `Library`                             | `{watchlist, progress}` of the chosen profile                                                                 |
| `PUT /api/v1/me/watchlist`, `PUT /api/v1/me/progress`, `DELETE /api/v1/me/progress/:title_id`        | `Library`                             |                                                                                                               |
| `POST /api/v1/me/merge-guest`                                                                        | `Library`                             | Guest library; `Idempotency-Key` required; lossless and idempotent                                            |
| `GET /api/v1/dev/outbox?email=`                                                                      | `{items}`                             | **Mock mode only**: the emails a preview account would have received                                          |

## Watch parties and notifications (mock, D-042)

All need a signed-in account; guests get 401 `UNAUTHENTICATED`.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/people` · `PUT/DELETE /people/{id}/follow` | `{items: Person[]}` · `Person` | People you can invite are the people you follow |
| `GET /api/v1/parties?tab=invites\|live\|upcoming\|hosting\|past` | `{items: Party[]}` | Only parties you host, joined, are invited to or asked to join |
| `GET /api/v1/parties/home` | `{live, invite}` | Home's "Live now" and invite banner |
| `POST /api/v1/parties` | `Party` | `{title_id, starts_at|null, invite: person ids}`; the code is made by the server |
| `POST /api/v1/parties/join` | `{party, status: joined|pending}` | `{code}` + `Idempotency-Key`; `PARTY_CODE_INVALID` 404, `PARTY_CODE_LOCKED` 429, `PARTY_LOCKED` 403, `AGE_RESTRICTED` 403 |
| `GET /api/v1/parties/{id}` | `Party` | `PARTY_NOT_FOUND` 404 for anyone not in it |
| `PATCH /api/v1/parties/{id}` | `Party` | Host: `locked`, `approve_code_joins`, `shared_control`, `starts_at` |
| `POST /parties/{id}/accept` · `/decline` · `PUT /reminder` · `POST /leave` | | Invitee and member actions; `INVITE_CLOSED` 409 |
| `POST /parties/{id}/code` · `/transfer` · `/cancel` · `/end` · `/watch-again` | `Party` | Host actions; `PARTY_HOST_ONLY` 403, `PARTY_STARTED` / `PARTY_NOT_LIVE` / `PARTY_OVER` 409 |
| `DELETE /parties/{id}/members/{member}` · `PUT …/mute` · `POST /requests/{user}/approve|deny` | `Party` | Host only |
| `PUT /api/v1/parties/{id}/playback` | `PartyPlayback` | Host, or anyone with shared control |
| `GET/POST /api/v1/parties/{id}/messages` | `{items}` / `PartyMessage` | `{text ≤ 500, reply_to}`; `SLOW_MODE` 429, `PARTY_MUTED` 403, `PARTY_NOT_JOINED` 403 |
| `POST /api/v1/parties/{id}/reactions` | 204 | `{emoji}` from the six reactions |
| `GET /api/v1/notifications` · `POST /notifications/read` | `{items, unread}` · 204 | `{ids?}`; no ids marks all read |

Realtime channel `party:{id}`: `sync {playback}`, `chat {message}`, `reaction {emoji}`, `typing {by, name}`.

## Movie Circles and clips (mock, D-043)

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/circles/{title}?to=&from=&thread=scene\|after_credits&episode_id=&unlocked=` | `CircleWindow` | Comments with `movie_time_sec ≤ to` only, `hidden_after`, `viewers`, reaction counts; `CIRCLE_LOCKED` 403 |
| `POST /api/v1/circles/{title}/comments` | `CircleComment` | `{text ≤ 400, movie_time_sec, spoiler, thread, episode_id}`; visibility follows the privacy setting; `SLOW_MODE` 429, `COMMENT_FILTERED` 422 |
| `PUT/DELETE /api/v1/circles/comments/{id}/like` · `DELETE /circles/comments/{id}` | `{likes, liked}` · 204 | Delete: own comments only |
| `POST /api/v1/circles/{title}/reactions` | 204 | `{counts: {emoji: n}}` batched |
| `POST /api/v1/clips` | `Clip` | `{title_id, episode_id, start_sec, end_sec, caption}`; `CLIPS_NOT_ALLOWED` 403, `CLIP_TOO_LONG` / `CLIP_TOO_SHORT` / `CLIP_TOO_LATE` 422 |
| `GET /api/v1/clips/{id}` (public) · `GET /clips/mine` · `DELETE /clips/{id}` | `Clip` · `{items}` · 204 | |

Realtime channel `circle:{title_id}`: `comment {comment}`, `reaction {emoji}`.

## Community (live since Increment 11, D-135 to D-140; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=community`)

People are opaque `pu_…` ids with a name and avatar. Kids profiles get `COMMUNITY_KIDS` 403 (except rating). Writing needs a verified email and no posting pause (`EMAIL_NOT_VERIFIED`, `ACCOUNT_CLOSING`, `COMMUNITY_PAUSED` with `details.until`).

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/groups?scope=mine\|discover` · `POST /groups` | `{items: Group[]}` · `Group` 201 | Discover lists public groups (guests too, latest 50); 10 new groups a day |
| `GET /api/v1/groups/{id}` | `Group` | Private: members only, else `GROUP_NOT_FOUND` 404; `invite_path` only for owner and admins |
| `POST /groups/{id}/join` `{token}` · `/leave` · `/invite` | `Group` | `GROUP_INVITE_INVALID` 404, `GROUP_FULL` 409, `OWNER_CANNOT_LEAVE` 409, `GROUP_ADMIN_ONLY` 403; `/invite` regenerates the link |
| `GET /groups/{id}/members` · `PUT …/members/{person}/role` `{role}` · `DELETE …/members/{person}` | `{items: GroupMember[]}` | `GROUP_OWNER_ONLY` 403, `MEMBER_NOT_FOUND` 404 |
| `GET/POST /groups/{id}/posts` · `DELETE …/posts/{post}` | `{items, last_event_id}` / `GroupPost` 201 | Kinds: message, title, poll, debate (no clip until Increment 14); `COMMENT_FILTERED` 422, `SLOW_MODE` 429, `TITLE_NOT_FOUND` 404; muted authors come `folded` |
| `PUT …/posts/{post}/vote` `{option}` · `PUT …/posts/{post}/side` `{side}` · `GET/POST …/posts/{post}/replies` | `GroupPost` / `{items: Reply[]}` | |
| `GET /groups/{id}/events?since=` | `{events, last_event_id, gap}` | The channel over HTTP when sockets fail; members only |
| `GET /groups/{id}/watchlist` · `PUT/DELETE /groups/{id}/watchlist/{title}` | `{items: GroupWatchItem[]}` | Titles the reader may watch |
| `GET /api/v1/people` · `PUT/DELETE /people/{person}/follow` | `{items: Person[]}` | People you have a relationship with (D-138); `PERSON_BLOCKED` 409, `PERSON_NOT_FOUND` 404 |
| `GET /api/v1/me/safety` · `PUT/DELETE /people/{person}/block\|mute` | `{blocked, muted}` | A block ends follows both ways |
| `POST /api/v1/reports` | `{id}` 201 | `{target: {kind: post\|reply\|review\|person, id}, reason, note}`; `REPORT_TARGET_NOT_FOUND` 404; one open report per target |
| `GET /titles/{id}/reviews?cursor=` | `{items: Review[], next_cursor}` | 20 a page, newest first |
| `GET /titles/{id}/my-review` · `PUT /titles/{id}/rating` `{rating}` · `PUT/DELETE /titles/{id}/review` | `MyReview` | `RATING_REQUIRED` 422; ratings move the title's average |
| `GET /api/v1/studio/moderation` · `POST /studio/moderation/{rep_id}` `{action: remove\|dismiss}` | `{items: ModerationReport[]}` / `ModerationReport` | Moderator role; reporters never shown; `REPORT_ACTION_INVALID` 422 (a person can only be dismissed); audit-logged |
| `POST /api/v1/parties` with `group_id` | `Party` 201 | Invites every other member (D-138); `GROUP_NOT_FOUND` 404, `GROUP_TOO_LARGE_FOR_PARTY` 409 |

Realtime channel `group:{id}` (members only): `subscribed`, `post {post}`, `changed` (reload the posts), `post_removed {post_id}`.

## Notifications, email and web push (Increment 12, D-142 to D-146; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=notifications`)

Responses are `Cache-Control: no-store`. The bell (`/notifications…`) stays in the parties area and "This wasn't me" in the auth area.

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `POST /api/v1/email/webhooks/brevo` | `{status: "ok", counts: {suppressed?, unsubscribed?, ignored?}}` | Brevo only: `Authorization: Bearer <BREVO_WEBHOOK_TOKEN>`, else `WEBHOOK_UNAUTHORISED` 401; over 256 KB `413`. One event or a list |
| `POST /api/v1/email/unsubscribe?token=` | `{scope, unsubscribed[]}` | The `List-Unsubscribe` target (RFC 8058 one-click, no body needed); `digest` or `all` turn off every non-security category; `TOKEN_INVALID` 400 |
| `GET /api/v1/email/preferences?token=` · `PUT …?token=` `{email: {category: bool}}` | `EmailPrefs {scope, address (masked), email}` | The preference centre, no sign-in; unknown category `VALIDATION_ERROR` 422 |
| `GET /api/v1/me/email-status` · `POST /me/email-status/resume` | `EmailStatus {address, state: delivering\|suppressed, reason, can_resume}` | Resume: spam, blocked, soft bounce; else `EMAIL_ADDRESS_UNDELIVERABLE` 409 |
| `GET /api/v1/studio/email` | `{day, sent, cap, percent, level: ok\|near\|party_only\|security_only, warn_percent, bulk_left, party_left, resets_at, held, digest_people, digest_items, suppressed_today}` | Admin role |
| `POST /api/v1/auth/not-me` `{token}` | `{signed_out, reset_sent}` | From the new-device email (7 days): every session ends, devices forgotten, a reset emailed if the account has a password; `TOKEN_INVALID` 400 |
| `GET /api/v1/push/config` | `{enabled, public_key}` | The VAPID public key, or `enabled: false` without keys |
| `GET /api/v1/push/subscriptions?endpoint=` · `POST /push/subscriptions` · `DELETE /push/subscriptions` `{endpoint}` · `DELETE /push/subscriptions/{id}` | `{items: [{id, label, data_saver_ok, created_at, last_sent_at, this_browser}]}` | Subscribe `{endpoint, keys: {p256dh, auth}, data_saver_ok}`: HTTPS on a push service host (`PUSH_SUBSCRIPTION_INVALID` 422), 10 per account (oldest dropped), 20 an hour, `PUSH_UNAVAILABLE` 409 without keys; `PUSH_SUBSCRIPTION_NOT_FOUND` 404 |

A push payload is `{title, body, href, tag}`, encrypted to the browser (RFC 8291, aes128gcm) and signed with VAPID (RFC 8292). The service worker shows it and opens `href` on this site only.

## Glow and downloads (Glow live, D-087, behind `NEXT_PUBLIC_API_LIVE_AREAS=glow`; downloads mock, D-046)

| Endpoint | Returns | Notes |
| --- | --- | --- |
| `GET /api/v1/studio/dashboard` | `ProducerDashboard` | Creators (their own titles), editors, moderators, admins (every title). `?days=7\|28\|90` (default 28; else `VALIDATION_ERROR` 422). `{source: live\|demo, scope: own\|all, days, timezone, since, until, totals: {plays, views, watch_seconds}, earnings: {amount_kobo, currency: NGN} \| null, daily: [{day, views, watch_seconds}] (every day, in the producer's time zone), titles: [{title_id, title, status, plays, views, watch_seconds, completion_rate \| null, retention: [20 shares]}] (≤20), places: {countries: [{country, name, views}], cities: [{city, country, views}] (≥5 views each), other_city_views}, scenes: [{title_id, title, episode_id, episode_label, start_sec, end_sec, reactions, emoji}] (≤5, in the period)}`. The period and days follow the account's time zone from Settings (default Africa/Lagos); retention and completion are defined in D-091. A view is a session that reached qualified watch time; `watch_seconds` is the credited play of views only. `earnings` is null on live figures (D-090). `source: demo` only for an account seeded with `seed-demo-dashboard` |
| `POST /api/v1/requests` | `FilmRequestIn` → `FilmRequestOut` | Signed-in accounts (guests 401). Exactly one of `title_text` (2–120) or `title_id` (id or slug), optional `year` (1888–2100) and `note` (≤280). 201 new; 200 with `already_requested: true` when this account had asked for the same film (D-092 demand key). 409 `REQUEST_ALREADY_AVAILABLE` with `details: {slug, title}` when the viewer can already watch it; 403 `REQUEST_NOT_ALLOWED` above the profile's age ceiling; 404 `TITLE_NOT_FOUND`; 422 `REQUEST_FILTERED` (links, blocked words); 429 after 20 a day |
| `GET /api/v1/requests` | `FilmRequests` | The account's requests, newest first (≤100): `{items: [{id, kind: text\|title, title_text, year, note, status: open\|linked\|arrived\|declined, decline_reason, title: {id, slug, title} \| null (arrived only), created_at, arrived_at}]}`. `?title_id=` narrows to requests for that catalogue title |
| `DELETE /api/v1/requests/{id}` | 204 | Withdraws one of the account's own requests; anyone else's or a missing one is 404 `REQUEST_NOT_FOUND` |
| `GET /api/v1/studio/requests` | `DemandDashboard` | Editors, moderators, admins. `?days=7\|28\|90\|all` (default 28), `status=open\|linked\|declined`, `q=` (in the names typed). `{days, totals: {requests, in_period, groups, open, linked, declined, arrived}, groups: [{key, label, kind, status, decline_reason, requests, in_period, arrived, first_at, last_at, years, countries: [{country, requests}] (top 5), notes (latest 3), title, suggestions (≤3)}]}` (≤50, most requested in the period first). Never who asked |
| `POST /api/v1/studio/requests/link` · `/decline` · `/reopen` | `{requests: n}` | Editors and admins; audited (`requests.linked`, `requests.declined`, `requests.reopened`). `link {key, title_id}` (refused for `title:` keys, 422); `decline {key, reason}` (2–200 characters, shown to requesters); `reopen {key}`. Arrived requests are left as they are. 404 `REQUEST_GROUP_NOT_FOUND` for an unknown key |
| `POST /api/v1/glow` | `GlowReply` | Guests and accounts. Body `{text? (≤500), mood?, constraints: {max_minutes (20–600), language, group_size (2–20)}}`. Reply `{reply, intent: {kind, moods, genres, countries, language, max_minutes, group_size, family, style: en\|pcm}, picks: [{title: TitleSummary, why}] (≤3), source: model\|catalogue\|refused, can_start_party}`. Picks are catalogue titles the viewer may watch; whys are checked against the title's record. `VALIDATION_ERROR` 422 (unknown mood, empty request), `RATE_LIMITED` 429 (`GLOW_PER_MINUTE` per account or guest IP). `cache-control: private, no-store` |
| `GET /api/v1/downloads/options/{title}` | `{items: DownloadOption[]}` | Accounts only; `DOWNLOADS_NOT_ALLOWED` 403 |
| `GET /api/v1/downloads` · `POST /downloads` · `POST /downloads/{id}/renew` · `DELETE /downloads/{id}` | `DownloadLicence` | `{title_id, episode_id, height}`; `DOWNLOAD_LIMIT` 409; 30-day licence |

## Studio (mock, D-047; the catalogue routes are live since Increment 5, uploads and jobs since Increment 6, encoding since Increment 7, subtitles since Increment 7b)

All routes need a Studio role; `STUDIO_FORBIDDEN` 403 otherwise.

| Endpoint | Notes |
| --- | --- |
| `GET /api/v1/studio/me` · `GET /studio/overview` | Roles; stats and 7-day analytics |
| `GET/POST /studio/titles` · `GET/PATCH/DELETE /studio/titles/{id}` | Metadata; `VALIDATION_ERROR` 422; published titles cannot be deleted |
| `PUT /studio/titles/{id}/rights` | Editors (live). `licence_type` (`direct_non_exclusive` or `direct_exclusive`, D-088; anything else 422), `licence_source`, `licence_proof_url`, `owner`, `starts_at`, `ends_at`, `territory_mode` + `territories`, `tier`, `drm_required` (turns downloads off), flags, `age_ratings` `[{territory, label, min_age}]` |
| `POST /studio/titles/{id}/status` | `in_review` · `draft` (+`note`) · `published` · `scheduled` (+`publish_at`, in the future); `RIGHTS_INVALID` (with `details.missing`), `VIDEO_NOT_READY`, `STATUS_CONFLICT`. Every title answer carries `publish_blockers` |
| `PUT /studio/titles/{id}/episodes/{episode}/release` | `{status: draft\|scheduled\|published, publish_at?}` → the title (D-079). On a published or scheduled title, editors only; otherwise whoever edits the title. `VIDEO_NOT_READY` until that episode's cut has published; `scheduled` needs a future time; `EPISODE_NOT_FOUND`. Audited. Each studio episode carries `id, markers, status, publish_at, video: none\|processing\|failed\|ready, job_id, duration_sec`; a `PATCH` of `seasons` edits them in place (ids, releases and cuts kept, new episodes are drafts, an episode with a video cannot be removed: `STATUS_CONFLICT`) |
| `GET /studio/licences/expiring?days=30` | Live. Published or scheduled titles whose licence ends within `days` (1–365), soonest first |
| `GET /studio/titles/{id}/subtitles` | Live with the `subtitles` area (D-073). `{asset_id, duration_sec, items: [track]}` for the title's cut (`asset_id` null before an upload). A track: `id`, `origin` (`auto`/`upload`), `audio_order`, `language`, `label`, `status` (`queued`/`running`/`draft`/`ready`/`failed`/`skipped`), `progress`, `cue_count`, `version`, `engine`, `language_probability`, `error`, `reviewed_by` (display name), `reviewed_at`, `updated_at`. Viewers see only `ready` tracks (Increment 8) |
| `GET /studio/titles/{id}/subtitles/{track}` | The track with `cues: [{start, end, text}]` (seconds) |
| `PUT /studio/titles/{id}/subtitles/{track}` | `{cues, version}`. A `ready` track stays live (the save is the review); others become `draft`. `VALIDATION_ERROR` ("Cue N …"), `SUBTITLES_CHANGED` 409 (stale version), `SUBTITLES_BUSY` 409 (being transcribed) |
| `POST /studio/titles/{id}/subtitles/{track}/approve` | `{version}` → `ready`. `SUBTITLES_NOT_DRAFT`, `SUBTITLES_CHANGED` |
| `POST /studio/titles/{id}/subtitles/{track}/withdraw` | A ready auto track back to `draft`. `SUBTITLES_NOT_READY` |
| `POST /studio/titles/{id}/subtitles/{track}/retry` | A failed auto track queued again. `SUBTITLES_NOT_FAILED` |
| `POST /studio/titles/{id}/subtitles` | 201. `{language (BCP 47), label?, format: srt\|vtt, data (base64, ≤ 2 MB decoded)}` → a ready `upload` track; the same language again replaces it. `SUBTITLES_NO_VIDEO`, `VALIDATION_ERROR` |
| `DELETE /studio/titles/{id}/subtitles/{track}` | 204, uploads only. `SUBTITLES_AUTO` |
| | Subtitle writes: Makers who can edit the title, rate limit 600/h, `SUBTITLES_NOT_FOUND` 404, every change audit-logged |
| `POST /studio/uploads` | Live with the `uploads` area (D-070). `{title_id, episode_id?, filename, size, type, duration_sec, width, height, rights_basis: owner\|licensed, rights_confirmed: true}`. 201 a new session, 200 the open session for the same file. `UPLOAD_TYPE`, `UPLOAD_SIZE`, `UPLOAD_PROBE`, `UPLOAD_RIGHTS`, `UPLOAD_EPISODE` (a series' upload names its episode, D-079), `UPLOAD_QUOTA` (creators), `STUDIO_FORBIDDEN`, `RATE_LIMITED` |
| `GET /studio/uploads/{id}` | `{id, title_id, part_size, parts: [{number, done, etag, sha256}], completed, job_id, expires_at}`: what storage holds (a resume needs nothing else) |
| `POST /studio/uploads/{id}/parts` | `{parts: [{number, sha256}]}` (1–16, hex SHA-256 of each part) → `{parts: [{number, url}], expires_at}`; URLs last 1 h and are signed for that checksum. `UPLOAD_CLOSED` 409 |
| `PUT {part url}` | To storage directly, with `x-amz-checksum-sha256: <base64 of the part's SHA-256>`; returns `ETag`. Changed bytes 400, another checksum 403 |
| `POST /studio/uploads/{id}/complete` | `Idempotency-Key` required; `{sha256, parts: [{number, etag}]}`, where `sha256` is the SHA-256 of the parts' SHA-256s. → the job (stage `probe`). `UPLOAD_INCOMPLETE`, `UPLOAD_CHECKSUM`, `UPLOAD_CLOSED`, `UPLOAD_COMPLETED` (another key) |
| `DELETE /studio/uploads/{id}` | Cancels an open upload; its parts are deleted. 204; `UPLOAD_CLOSED` |
| `GET /studio/jobs` · `POST /studio/jobs/{id}/retry` | Latest 100 jobs (creators: their titles). Stages `probe → waiting → h264 → av1 → ready`, or `failed` with `error`. `progress` is 0–1 over the whole job. `renditions`: one per thing the encoder makes (D-071): `name` (`posters`, `audio_0`, `h264_720p`, `av1_240p`, …), `stage`, `kind` (`posters`/`audio`/`video`), `codec`, `status` (`pending`/`running`/`done`/`failed`), `progress`, `width`, `height`, `language` (BCP 47), `label`, and once done `bytes`, `avg_kbps`, `peak_kbps`, `encode_seconds`; `error` when failed. `subtitles`: the job's auto tracks `[{id, language, label, status, progress}]`, run beside the stages (D-073). `published`: posters, audio and H.264 up to 720p are live and the title can be published (D-072); 1080p joins while the job is still in `h264`, then AV1. Retry restarts the failed stage and makes again only the renditions that failed. Retry: `JOB_NOT_FAILED`, `JOB_NOT_RETRYABLE` (file rejected), `JOB_NOT_FOUND` |
| `GET /studio/collections` · `PATCH /studio/collections/{id}` · `POST …/move` | Live. Hero first; published titles only |

Live Studio catalogue routes (titles, rights, status, licences, collections) need a Studio role and a recent two-step check (D-065). Creators see and edit only their own titles; moderators read only; editors and admins edit everything. Every change is audit-logged and clears the catalogue cache.
| `GET /studio/users` · `PUT /studio/users/{id}/roles` | Admins; `LAST_ADMIN` |
| `GET /studio/moderation` · `POST /studio/moderation/{id}` | `{action: remove|dismiss}` |
| `GET /studio/audit` | Latest 200 changes |

## Producer onboarding (live since P1, D-101 to D-104; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=onboarding`)

| Endpoint | Notes |
| --- | --- |
| `GET /api/v1/producer-agreement` | Public. The current licence text: `{version, placeholder, notice, heading, body}`. While `placeholder` is true, show `notice` with it |
| `GET /producer-applications/me` | Signed in. `{application (latest, or null), is_creator, can_apply}` |
| `POST /producer-applications` | 201. `{legal_name, company?, applicant_role: producer\|director\|distributor\|rights_holder, country (ISO 3166), phone?, website? (https), film_title, film_kind: movie\|series, film_year, film_language, synopsis (20–1000), screener_url? (https), rights_statement: own_all\|licensed, note?, confirmed: true}`. `EMAIL_NOT_VERIFIED` 403, `APPLICATION_PENDING` 409, `ALREADY_CREATOR` 409, `VALIDATION_ERROR` 422, `RATE_LIMITED` (5 a month) |
| `POST /producer-applications/{id}/withdraw` | 204. Pending only: `STATUS_CONFLICT`; `APPLICATION_NOT_FOUND` |
| `GET /studio/applications?status=pending\|approved\|declined\|withdrawn` | Editors. `{items: [application + account_email, account_name, earlier], pending}`; pending oldest first, others newest first, 100 at most |
| `POST /studio/applications/{id}/approve` | Editors. The account gets the `creator` role; notice + email (`producer_approved`). `STATUS_CONFLICT` if already decided |
| `POST /studio/applications/{id}/decline` | Editors. `{reason}` (2–300, shown to the applicant); notice + email (`producer_declined`) |
| `GET /studio/titles/{id}/agreement` | Whoever can see the title. `{status: none\|current\|outdated, required, agreement, acceptance, terms: {share_pct, effective_from, default, can_edit}}`. `required` is false for titles the team made; `can_edit` is true for editors while a producer title is not out (D-105) |
| `PUT /studio/titles/{id}/agreement/terms` | Editors and admins, producer titles, draft or in review. `{share_pct (0–100, two decimals), effective_from (date or null: the day of acceptance)}` → the title's agreement. Audit-logged; a change after an acceptance makes it `outdated`. `STUDIO_FORBIDDEN`, `STATUS_CONFLICT` 409, `VALIDATION_ERROR` |
| `POST /studio/titles/{id}/agreement` | The creator who submitted the title, while draft or in review. `{agreement_version, revenue_share_pct, effective_from (both as shown in `terms`), licensor, signer_name, signer_capacity, territory_mode: worldwide\|countries, territories, term_years (1–10), downloads, clips, guest_playback, translation, music_basis: original\|licensed\|mixed\|none, music_tracks: [{title, rights_holder, licence}], music_confirmed, cast_consent, minors, guardian_consent, authorised}` → the title's agreement, with `acceptance` (`text`, `text_sha256`, `revenue_share_pct`, `revenue_effective_from`, `accepted_at`, `ends_at`, …). Fills the title's rights. `AGREEMENT_CHANGED` 409, `STUDIO_FORBIDDEN`, `STATUS_CONFLICT`, `VALIDATION_ERROR` (one message per missing declaration), 20 a day |
| `POST /studio/titles/{id}/status` | Now also `AGREEMENT_REQUIRED` 422: a producer's title goes to `in_review` only with a current acceptance. Studio titles carry `agreement: none\|current\|outdated` |
| `GET /studio/titles/{id}/episodes/{episode}/frames` | `{items: [{index 1–3, url}], expires_at}`: the cut's poster frames, signed for 10 minutes; empty before the cut has posters |
| `POST /studio/titles/{id}/episodes/{episode}/still/upload` | `{content_type: image/jpeg\|png\|webp, size (≤ 10 MB), sha256 (base64)}` → `{key, url, headers}`. `PUT {url}` with exactly those headers, straight to storage. `STILL_TOO_LARGE` |
| `POST /studio/titles/{id}/episodes/{episode}/still` | 202. `{source: frame, frame: 1–3}` or `{source: upload, key}` → `{status: processing, source, src, srcset, error}` (the current still stays until the new one is ready). `STILL_NO_FRAME`, `STILL_NOT_UPLOADED`, 60 an hour |
| `DELETE /studio/titles/{id}/episodes/{episode}/still` | 204. Its files are deleted |
| Studio episodes | Each carries `synopsis` (≤ 600; left out of a `PATCH`, kept) and `still: {status: none\|processing\|ready\|failed, source, src, srcset, error}` |
| Public episodes | `GET /titles/{slug}` episodes carry `still` (the 640 wide WebP) and `still_srcset` (320/640/1280), from `MEDIA_PUBLIC_URL/a/art/...`, or null |

## Monetisation (live since P2, D-107 to D-113; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=billing`)

Amounts are in kobo and include VAT; each carries its `vat_kobo`. `PAYMENTS_PROVIDER=none` answers `503 PAYMENTS_UNAVAILABLE` on checkout and `available: false` in the offers.

| Endpoint | Notes |
| --- | --- |
| `GET /billing/offers` | Public. `{available, currency: NGN, vat_rate_pct, prices_include_vat: true, premium: [{interval: monthly\|yearly, price_kobo, vat_kobo}], benefits, free_max_height, premium_max_height, grace_days, one_period_channels}` |
| `POST /billing/checkout` | Signed in, verified email. `Idempotency-Key` required (`IDEMPOTENCY_KEY_REQUIRED`); the same key returns the same payment. `{item: premium_monthly\|premium_yearly\|ticket\|party_tickets, renew? (premium; false = one period by card, transfer or USSD), title? (tickets), party_id? + seats 1–50 (party_tickets, host only)}` → 201 `{reference, authorization_url, amount_kobo, vat_kobo}`. `ALREADY_PREMIUM` 409, `TICKET_HELD` 409, `PREMIERE_NOT_ON_SALE` 409, `EMAIL_NOT_VERIFIED` 403, `PARTY_NOT_FOUND`, `RATE_LIMITED` |
| `POST /billing/verify` | Signed in. `{reference}` → the payment (`status: pending\|success\|failed\|abandoned`). The API asks Paystack; the browser's word is never taken. `PAYMENT_NOT_FOUND` |
| `POST /payments/paystack/webhook` | Paystack only: `x-paystack-signature` (HMAC-SHA512 of the raw body), else 401 `WEBHOOK_SIGNATURE_INVALID`. Events are deduped and re-verified with Paystack before acting: `charge.success`, the `subscription.*` and `invoice.*` events, and `refund.*`; others are acknowledged and ignored |
| `GET /billing/me` | Signed in. `{premium, ads, max_height, downloads, subscription: {status: active\|non_renewing\|past_due\|ended, interval, renews, current_period_end, grace_until, price_kobo} \| null, payments, tickets}` |
| `POST /billing/subscription/cancel` | Signed in. Stops renewal; Premium lasts to the end of the period. `NO_SUBSCRIPTION` 404 |
| `GET /premieres/{slug}/access?party=` | Public. `{premiere: {starts_at, ends_at, price_kobo, vat_kobo, access_hours, state: upcoming\|live\|over} \| null, needs_ticket, ticket, can_buy, party_seats_left, reason}` |
| `POST /playback/{id}` | Now `{episode_id?, party_id?}`; the session adds `max_height`, `premium` and `ad` (a pre-roll, or null). `PREMIERE_TICKET_REQUIRED` 403, `PREMIERE_NOT_STARTED` 403 (`details.starts_at`) |
| `GET /ads/banner?slot=title\|home` | The free tier's banner, or null (Premium, kids, nothing running). `private, no-store` |
| `POST /ads/events` | 204. `{token, event: impression\|click\|skip\|complete}`, counted once per token and event; 120 per 10 minutes |
| `GET /studio/payments?status=&purpose=&q=&cursor=` | Editors. `{items: [payment + account, email, refundable_kobo, refunds], next_cursor, totals: {gross_kobo, vat_kobo, net_kobo, refunded_kobo}}`. `q` is an exact reference or email |
| `POST /studio/payments/{id}/refund` | Editors. `{amount_kobo? (≥ 100; default: all that is left), reason (3–500), end_access (default true)}` → 201 `{id, amount_kobo, status: pending\|processed\|failed, …}`. Audit-logged; email to the customer. `REFUND_TOO_LARGE` 409, `PAYMENT_NOT_REFUNDABLE` 409 |
| `GET/PUT/DELETE /studio/titles/{id}/premiere` | Editors. `{starts_at, ends_at (with time zone), price_kobo (≥ 10,000), access_hours (1–336)}`. `PREMIERE_HAS_TICKETS` 409: once sold, the window and hours can only grow, and delete is refused (end it early instead). `PREMIERE_NOT_FOUND` |
| `GET/POST /studio/ads`, `PATCH/DELETE /studio/ads/{id}` | Editors. `{placement: preroll\|banner, name, sponsor, headline, click_url (https or null), starts_at, ends_at, weight 1–10, seconds 3–15, skip_after 0–5 (≤ seconds), territories}`; `status: draft\|active\|paused`. `AD_IMAGE_REQUIRED` 409 to run without a picture |
| `POST /studio/ads/{id}/image/upload` | Editors. `{content_type: image/jpeg\|png\|webp, size (≤ 2 MB), sha256 (base64)}` → `{key, url, headers}`; `PUT` straight to storage. 30 an hour |
| `POST /studio/ads/{id}/image` | 202. `{key}`: converted in the sandbox (`AD_IMAGE_NOT_UPLOADED`, `AD_IMAGE_TOO_LARGE`) to WebP (1280/640 for pre-rolls, 1200/600 for banners), served from `MEDIA_PUBLIC_URL/a/ads/…` |
| `GET /studio/ads/{id}/stats?days=` | Editors. `[{day, impressions, clicks, skips, completes}]` |

## Producer payouts (live since P3, D-114 to D-121; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=payouts`)

All under `/studio/payouts`. With `PAYMENTS_PROVIDER=none` the routes that reach Paystack answer `503 PAYOUTS_UNAVAILABLE`; Paystack not answering is `502 PAYMENTS_PROVIDER_DOWN`. Amounts are whole kobo; months are `YYYY-MM` in `PAYOUT_TIMEZONE` (Africa/Lagos). Producers are the creator role; every route below **Runs** is admins only (`FORBIDDEN` 403 otherwise). Every change is audit-logged (`payouts.*`). Downloads carry `Content-Disposition` (exposed to the web app's origin).

| Endpoint | Notes |
| --- | --- |
| `GET /me` | Creator. `{account, pending (a change waiting for its hold), balance_kobo, reserve_held_kobo, next_reserve_release, minimum_kobo, withholding_pct, reserve_pct, reserve_days, hold_hours, statements: [{line_id, month, run_status, earnings_kobo, payable_kobo, status, transfer_reference, transfer_status}]}`, last 36 approved months. An account is `{id, bank_name, last4, account_name, status: active\|pending, hold_until, created_at}` |
| `GET /banks` | Creator. Paystack's Nigerian banks `[{name, code}]`, cached |
| `POST /account/resolve` | Creator. `{bank_code, account_number (10 digits)}` → `{token, bank_name, last4, account_name}`: the name Paystack returns, held for 15 minutes against the token. `PAYOUT_ACCOUNT_UNRESOLVED` 422, `RATE_LIMITED` |
| `POST /account/confirm` | Creator. `{token, password}` → 201 the account. The first one is active at once if the password was given; any change waits `PAYOUT_ACCOUNT_HOLD_HOURS` (`status: pending`, `hold_until`), with an alert email. A wrong password spends the token (422). `PAYOUT_RESOLVE_EXPIRED` 409 |
| `DELETE /account/pending` | Creator. 204: cancels a pending change. `PAYOUT_NO_PENDING_CHANGE` 404 |
| `GET /statements/{line_id}.csv`, `.pdf` | The line's producer, or an admin. The statement for one approved month. `PAYOUT_STATEMENT_NOT_FOUND` 404 (also for someone else's line) |
| `GET /runs` | Admin. `[{id, month, status: draft\|approved, digest, figures, prepared_by, prepared_at, approved_by, approved_at, total_payable_kobo, paying}]`. `figures`: `{month, timezone, subscriptions_kobo, subscription_fees_kobo, ads_kobo, refunds_kobo, carried_in_kobo, pool_kobo, carried_out_kobo, qualified_seconds, excluded_seconds, platform_seconds, flags_added, withholding_pct, reserve_pct, reserve_days, minimum_kobo}` |
| `POST /runs` | Admin. `{month}` → 201 the run with `lines`. Prepares, or prepares again, the month's draft. `PAYOUT_MONTH_INVALID` 422, `PAYOUT_MONTH_OPEN` 409 (not ended), `PAYOUT_MONTH_OUT_OF_ORDER` 409, `PAYOUT_DRAFT_OPEN` 409 (another month's draft), `PAYOUT_RUN_APPROVED` 409 |
| `GET /runs/{id}` | Admin. The run with `lines: [{id, producer_id, producer_name, producer_email, licensor, earnings_kobo, withholding_kobo, reserve_kobo, released_kobo, carried_kobo, payable_kobo, status: pay\|below_minimum\|no_account\|account_on_hold\|nothing_due, bank_name, account_last4, account_name, name_differs, earnings: [{title_id, title_name, kind: pool\|premiere, views, qualified_minutes, excluded_minutes, gross_kobo, fees_kobo, share_bp, share_kobo}], transfers: [{id, attempt, reference, amount_kobo, status: queued\|pending\|otp\|success\|failed\|reversed\|unknown, failure, completed_at}]}]`. `PAYOUT_RUN_NOT_FOUND` 404 |
| `POST /runs/{id}/approve` | Admin. `{digest}` (the digest reviewed) → the approved run; transfers start. `PAYOUT_RUN_CHANGED` 409, `PAYOUT_RUN_NOT_DRAFT` 409, `PAYOUT_SECOND_ADMIN` 403 (with `PAYOUTS_TWO_PERSON=true`) |
| `DELETE /runs/{id}` | Admin. 204: discards a draft. `PAYOUT_RUN_NOT_DRAFT` 409 |
| `GET /export.csv` | Admin. Every approved run, one row per producer per run (the accountant export) |
| `GET/POST /ad-revenue`, `DELETE /ad-revenue/{id}` | Admin. `{month, sponsor, amount_ngn (VAT included), ad_id?, note?}` → 201 `{id, month, sponsor, ad_id, amount_kobo, vat_kobo, net_kobo, note, created_at}`. `PAYOUT_RUN_APPROVED` 409 once the month is paid, `AD_REVENUE_NOT_FOUND` |
| `GET /flags?month=` | Admin. `[{session_id, reason: blocked_account\|automation\|account_hours\|repeat_views\|shared_network\|manual, note, title_id, user_id, qualified_at, credited_minutes, device, cleared_at, clear_note}]` |
| `POST /flags` | Admin. 201. `{session_id, note}`: a manual flag |
| `POST /flags/{session_id}/{reason}/clear` | Admin. `{note}`: the session counts again from the next prepare |
| `GET/POST /blocklist`, `DELETE /blocklist/{user_id}` | Admin. `{user_id, reason}` → 201 `{user_id, display_name, reason, created_at}`. Viewing by a blocked account never counts. `USER_NOT_FOUND`, `PAYOUT_BLOCK_NOT_FOUND` |
| `POST /payments/paystack/webhook` | Also `transfer.success`, `transfer.failed`, `transfer.reversed`: re-verified with Paystack by reference before anything changes |

## Producer trust (live since P4, D-122 to D-128; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=protection`)

`POST /playback/{title}` answers `watermark` (`XXXX-XXXX`) when the session is marked: the title is in a live premiere, or its producer turned the watermark on; otherwise `null`. A premiere-blocked account gets `403 PREMIERE_BLOCKED` from playback and ticket checkout; a suspended one gets `403 ACCOUNT_SUSPENDED` from sign-in, and its sessions are revoked. Studio roles: **admin**; **staff** = editor, moderator (and admin); **producer** = creator, on titles they submitted. Every change is audit-logged.

| Endpoint | Notes |
| --- | --- |
| `POST /piracy-reports` | Account. `{title_id, url, platform?: youtube\|telegram\|facebook\|tiktok\|website, note?}` → 202 `{received, platform}`. Joins the copy's case (one count per account per copy). `LINK_INVALID` 422, `TITLE_NOT_FOUND` 404, `RATE_LIMITED` (10 a day) |
| `POST /studio/protection/trace` | Admin. `{code}` (case, dashes and spaces ignored) → `{code, issued_at, reason: premiere\|producer, title_id, title, episode_id, session: {id, device, territory, network_hash, party_id, started_at, last_seen_at, ended_at, played_seconds}, account: {id, email, display_name, created_at, suspended_at, suspended_reason, premiere_blocked, watermarked_sessions} \| null (a guest)}`. `WATERMARK_CODE_INVALID` 422, `WATERMARK_CODE_NOT_FOUND` 404, `RATE_LIMITED` (60 an hour). Every look-up is audited |
| `GET /studio/protection/accounts/{user_id}` | Admin. The account as above |
| `POST /studio/protection/accounts/{user_id}/restrict` | Admin. `{block_premieres (default true), suspend (default true), reason (3–300), code?}` → the account. Emails the holder. `NOTHING_TO_DO` 422, `USER_NOT_FOUND` 404, `CANNOT_RESTRICT_SELF` 409, `CANNOT_RESTRICT_STAFF` 409 |
| `POST /studio/protection/accounts/{user_id}/lift` | Admin. `{premieres, suspension, note?}` → the account |
| `GET/PUT /studio/titles/{title_id}/protection` | Producer or editor. `{watermark_always}` → `{title_id, watermark_always, updated_at}` |
| `GET /studio/takedowns` | Studio. `?status=&platform=&title_id=&open_only=true&cursor=&limit=` → `{items, next_cursor, counts: {status: n}}`. A case: `{id, title_id, title, platform, url, status: new\|reviewing\|notice_sent\|removed\|rejected\|dismissed, source: viewer\|producer\|monitor\|staff, reports, created_at, updated_at, notice_sent_at, removed_at, closed_at}`. Producers see their titles' cases only |
| `POST /studio/takedowns` | Producer (own title) or staff. `{title_id, url, platform?, note?}` → 201 the case (an existing case for the same copy if there is one). `RATE_LIMITED` (50 a day) |
| `GET /studio/takedowns/{id}` | The case with `events: [{kind: opened\|reported\|status\|note\|notice, status, note, actor, at}]` (reporters are never named) and `can_manage`. `TAKEDOWN_NOT_FOUND` 404 |
| `POST /studio/takedowns/{id}/status` | Staff. `{status, note?}` → the case; sets the notice, removed and closed dates |
| `POST /studio/takedowns/{id}/notes` | Producer or staff. `{note}` → the case |
| `GET /studio/takedowns/{id}/notice` | Staff. `{platform, subject, body, where_to_send, review_note}`: a draft for counsel's review; never sent by the API |
| `POST /studio/takedowns/{id}/notice-copied` | Staff. 204: records that the draft was copied |
| `GET /studio/monitor` | Staff. `{enabled, searches_per_day, searched_today, last_run_at, titles_never_searched}` |
| `GET /studio/monitor/hits` | Staff. `?status=new\|dismissed\|case_opened&cursor=&limit=` → `{items: [{id, title_id, title, video_id, url, video_title, channel_title, published_at, duration_sec, reason, status, case_id, found_at}], next_cursor}` |
| `POST /studio/monitor/hits/{id}/dismiss`, `/open-case` | Staff. → the suspect. `MONITOR_HIT_REVIEWED` 409, `MONITOR_HIT_NOT_FOUND` 404 |
| `POST /studio/monitor/run` | Admin. 202 `{queued}`. `MONITOR_OFF` 409 without `YOUTUBE_API_KEY` |
| `GET /appeals/{token}` | No sign-in: the token from the restriction email is the credential (D-128). → `{status: invited\|open\|upheld\|overturned, reason, suspended, premieres, restricted_at, expires_at, submitted_at, decided_at}`. `APPEAL_LINK_INVALID` 404 (unknown, or replaced by a newer restriction), `APPEAL_LINK_EXPIRED` 410 (60 days, unsent), `RATE_LIMITED` (30 an hour per IP) |
| `POST /appeals/{token}` | `{message (20–2000)}` → the view, `status: open`. `APPEAL_ALREADY_SENT` 409 |
| `GET /studio/protection/appeals` | Admin. `?status=open\|decided&cursor=&limit=` → `{items: [{id, user_id, email, display_name, status, reason, suspended, premieres, code, message, restricted_at, submitted_at, decided_at, decision_note, still_suspended, still_blocked}], next_cursor, open}` |
| `POST /studio/protection/appeals/{id}/decide` | Admin. `{outcome: upheld\|overturned, note (3–1000)}` → the appeal. Overturned lifts what the restriction did; the holder is emailed the note. `APPEAL_NOT_FOUND` 404, `APPEAL_DECIDED` 409 |

## Food ordering (P5, D-129 to D-133; off unless `FOOD_ENABLED`; mock kept behind `NEXT_PUBLIC_API_LIVE_AREAS=food`)

Accounts only, never kids profiles (`FOOD_KIDS` 403). With food off, every route but `GET /food/link` answers `FOOD_OFF` 404. Money is integer minor units with an ISO currency. Chowdeck errors: `FOOD_UNAVAILABLE` 502 (unreachable), `FOOD_TOOL_FAILED` 422 (the tool's own message), `FOOD_TOOL_MISSING` 502, `FOOD_TOOL_ARGS` 502 (a required argument we can't fill), `FOOD_NOT_LINKED` 409, `FOOD_LINK_EXPIRED` 409 (the refresh was refused; link again).

| Endpoint | Notes |
| --- | --- |
| `GET /food/client.json` | Public. Our OAuth client ID metadata document (`client_id`, `client_name`, `redirect_uris`, `grant_types`, `token_endpoint_auth_method: none`) |
| `GET /food/link` | `{enabled, linked, linked_at, scopes}` |
| `POST /food/link` | `{next}` (a path on our site) → `{authorize_url}`: Chowdeck's page, with PKCE and a 10-minute single-use state. `RATE_LIMITED` (10 per 10 minutes) |
| `GET /food/oauth/callback` | Chowdeck returns here. 303 to `{next}?chowdeck=linked\|denied\|error` (before any `#fragment`) |
| `DELETE /food/link` | 204. Deletes the tokens |
| `GET /food/tools` | `{items: [{name, description, role, input_schema}]}` from Chowdeck's `tools/list`. `role`: `addresses\|restaurants\|menu\|cart_add\|cart_view\|prepare\|confirm\|checkout_status\|order_status\|order_timeline\|other` |
| `POST /food/tools/{name}` | `{arguments}` → `{result}`. Undeclared arguments are dropped. `FOOD_USE_CHECKOUT` 403 for the checkout and placing tools. `RATE_LIMITED` (120 per 10 minutes) |
| `POST /food/quotes` | `{arguments, title_id?, party_id?, tell_party}` → calls `prepare_checkout` → `{id, amount_minor, currency, lines: [{name, quantity, amount_minor}], fees: [{label, amount_minor}], eta_min, expires_at}` (15 minutes). `FOOD_QUOTE_UNCLEAR` 502, `PARTY_NOT_FOUND` 404 (not in the room). `RATE_LIMITED` (20 per 10 minutes) |
| `POST /food/quotes/{id}/place` | `Idempotency-Key` required (`IDEMPOTENCY_KEY_REQUIRED` 400). Calls `confirm_checkout`, then `get_checkout_status` → the order. The same key returns the same order. `FOOD_QUOTE_EXPIRED` 410 (used or older than 15 minutes), `FOOD_PLACE_UNKNOWN` 502 (Chowdeck didn't answer: check the Chowdeck app before trying again) |
| `GET /food/orders` | `{items}`: the last 12 hours, newest first, at most 5 |
| `GET /food/orders/{id}` | `{id, amount_minor, currency, payment: pending\|paid\|failed, status, delivered, title_id, party_id, told_party, payment_url, timeline: [{status, label, at}], created_at}`. Asks Chowdeck at most every 15 s. `FOOD_ORDER_NOT_FOUND` 404 |

## Accounts (Increment 4, live)

Sessions use an httpOnly cookie. Every change made under a session sends back the `x-csrf-token` header from the last response (D-065). Rate-limited requests answer 429 `RATE_LIMITED` with `Retry-After`.

| Method and path | Who | Notes |
| --- | --- | --- |
| `GET /auth/session` | anyone | `SessionInfo {user, profile, profiles_count}`; guests get nulls |
| `POST /auth/signup` | anyone | `{email, password, display_name, next?}`: always 202 `{status: "check_email", email}`. A new address gets a link that creates the account (24 h); a taken one gets an email to its owner (D-066). 3 per email per hour, then silent |
| `POST /auth/login` | anyone | `{email, password, challenge?}`. Failures slow down (per email after 3, up to 30 s; per IP after 10, up to 60 s): 429 with `Retry-After`. From 3 failures per email or 10 per IP, 403 `CHALLENGE_REQUIRED` until a Turnstile answer comes. Never a lockout. 409 `ACCOUNT_DELETION_PENDING` |
| `POST /auth/logout` | session | 204 |
| `POST /auth/verify` | anyone | `{token}`, single use, 24 h. A sign-up link creates the account (verified, one profile) and signs in; 409 `ACCOUNT_EXISTS` if the address was taken meanwhile |
| `POST /auth/restore` | anyone | `{token}` from the deletion email (7 days): cancels the deletion, 204 |
| `POST /auth/verify/resend` | session | 204; 3 per hour |
| `POST /auth/password/forgot` | anyone | `{email}`: always 204 (no enumeration) |
| `POST /auth/password/reset` | anyone | `{token, password}`: single use, 1 h; signs out every device, lifts the address's slowdown |
| `POST /auth/password/change` | session | `{current, password}`; 409 `NO_PASSWORD` for Google-only accounts; signs out other devices and gives this one a new session token |
| `GET /auth/sessions`, `POST /auth/sessions/revoke-all` | session | device list (`Chrome on Android`); sign out everywhere |
| `GET /auth/google/start?next=`, `GET /auth/google/callback` | anyone | 302 redirects; 503 `GOOGLE_NOT_CONFIGURED` without keys |
| `POST /auth/mfa/totp/setup`, `POST /auth/mfa/totp/enable`, `POST /auth/mfa/verify`, `DELETE /auth/mfa/totp` | session | TOTP (RFC 6238). Enable takes six digits and returns `{backup_codes}` (ten, shown once); verify takes six digits or a backup code `XXXX-XXXX`. Enable and verify give the session a new token |
| `POST /auth/mfa/backup-codes` | session, MFA on | `{code}` (a fresh authenticator code, not a backup code): ten new codes, the old ones stop working |
| `GET/POST /profiles`, `PATCH/DELETE /profiles/{id}`, `POST /profiles/{id}/select` | session | up to 5; Kids sets `max_age` 10 |
| `GET /me/library`, `PUT /me/watchlist`, `PUT /me/progress`, `DELETE /me/progress/{title_id}` | profile | 500 watchlist items, 100 progress records |
| `POST /me/merge-guest` | profile | needs `Idempotency-Key`; lossless and idempotent |
| `GET/PUT /me/settings` | session | notifications per category x channel, quiet hours, privacy |
| `GET /me/export` | session | `{exported_at, user, profiles, libraries, settings, roles, circles, records, withheld}`. `records`: every table with rows about the person, by table name (D-134): e.g. `playback_sessions`, `watermark_codes`, `piracy_reports`, `restriction_appeals`, `food_links`, `food_orders`, `payments`, `payout_lines`, `audit_logs` (what they did, without whom; what was done to their account, without who). `withheld`: the columns left out (credentials, private storage keys) and what they are |
| `DELETE /me` | session | delete needs `{email, password}`: 202 `{delete_after}` (7 days), signs out every device, emails a link to keep the account; erased by the hourly `accounts.purge` task |
| `GET /studio/me` | session | `{roles, mfa_enabled, mfa_fresh, mfa_backup_codes_left}` |
| `GET /studio/users?cursor=&limit=`, `PUT /studio/users/{id}/roles` | admin + fresh MFA | audit-logged; a role change signs the user out everywhere (your own: a new token here, other devices out) |

| Code | Status | Meaning |
| --- | --- | --- |
| `CSRF_FAILED` | 403 | A change under a session without the right `x-csrf-token` |
| `STUDIO_FORBIDDEN` | 403 | The account's roles do not allow this |
| `MFA_REQUIRED` | 403 | A staff action without a recent two-step check |
| `MFA_SETUP_REQUIRED` / `MFA_ALREADY_ENABLED` / `MFA_NOT_ENABLED` / `MFA_REQUIRED_FOR_STAFF` | 409 | Two-step state does not allow the request |
| `NO_PASSWORD` | 409 | The account signs in with Google only |
| `USER_NOT_FOUND` | 404 | No such user (Studio) |
| `LAST_ADMIN` | 409 | The change would leave Studio without an admin, or removes your own admin role |
| `GOOGLE_NOT_CONFIGURED` | 503 | Google sign-in keys are not set |
| `BAD_CURSOR` | 400 | A Studio users page cursor is malformed |
| `CHALLENGE_REQUIRED` / `CHALLENGE_FAILED` | 403 | Sign-in needs a Turnstile answer / the answer did not verify |
| `ACCOUNT_EXISTS` | 409 | A sign-up link opened after the address got an account another way |
| `ACCOUNT_DELETION_PENDING` | 409 | The account is set to be deleted; the emailed link keeps it |
