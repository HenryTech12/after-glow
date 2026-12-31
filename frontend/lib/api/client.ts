// Typed /api/v1 client. One code path for both modes:
// - mock (default until the backend modules land): requests resolve in-process against the MSW
//   handlers, loaded lazily so they never weigh on the first-route bundle;
// - live: requests go to NEXT_PUBLIC_API_URL over the network with a timeout.
// During Phase B, NEXT_PUBLIC_API_LIVE_AREAS (e.g. "auth") sends only the areas whose backend is
// done to the live API; the rest stay on the mock, which then takes its identity from the live
// session (mocks/identity.ts).
import type {
  AccountExport,
  AccountSettings,
  ApiErrorBody,
  DeviceSession,
  Facets,
  HomeFeed,
  Library,
  Page,
  PlaybackHeartbeat,
  PlaybackSession,
  QoeBatch,
  Profile,
  ProgressRecord,
  SessionInfo,
  StudioRole,
  WatchlistItem,
  Review,
  PopularSearches,
  SearchResults,
  SubtitleTranslation,
  TitleDetail,
  TitleQuery,
  TitleSummary,
} from './types'

export type ApiMode = 'mock' | 'live'

export const API_MODE: ApiMode = process.env.NEXT_PUBLIC_API_MODE === 'live' ? 'live' : 'mock'
export const LIVE_BASE = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000').replace(
  /\/$/,
  '',
)

/** Backend areas that can go live one by one (Phase B, D-065). */
export type ApiArea =
  | 'auth'
  | 'catalogue'
  | 'uploads'
  | 'subtitles'
  | 'playback'
  | 'circles'
  | 'parties'
  | 'glow'
  | 'producer'
  | 'requests'
  | 'onboarding'
  | 'billing'
  | 'payouts'
  | 'protection'
  | 'food'
  | 'community'
  | 'notifications'
// Inlined at build time, so a build without live areas drops the mixed-mode code entirely.
const LIVE_AREAS_ENV = process.env.NEXT_PUBLIC_API_LIVE_AREAS ?? ''
const LIVE_AREAS = new Set(
  LIVE_AREAS_ENV.split(',')
    .map((a) => a.trim())
    .filter(Boolean),
)

// Accounts (Increment 4): sign-in, profiles, the library, account settings, Studio roles.
const AUTH_PATH =
  /^\/(auth\/|profiles(\/|$)|me\/(library|watchlist|progress|merge-guest|settings|export)(\/|$)|me$|studio\/(me|users)(\/|$))/

// Catalogue (Increment 5): home, browse, title pages, search, people, and the Studio catalogue
// (titles, rights, status, episode releases, collections, licences). Reviews and ratings are
// Community's.
const CATALOGUE_PATH =
  /^\/(home|catalogue\/(facets|scope)|titles(\/[^/]+(\/similar)?)?|search(\/popular)?|people\/[^/]+\/titles|studio\/(titles(\/[^/]+(\/(rights|status|episodes\/[^/]+\/release))?)?|collections(\/[^/]+(\/move)?)?|licences\/expiring))$/

// Uploads (Increment 6): Studio direct upload and processing jobs (D-070). Part PUTs go
// straight to storage; in mock mode to the mock bucket.
const UPLOADS_PATH = /^\/studio\/(uploads(\/[^/]+(\/(parts|complete))?)?|jobs(\/[^/]+\/retry)?)$/

// Subtitles (Increment 7b): Studio review of auto drafts and creator uploads (D-073).
const SUBTITLES_PATH = /^\/studio\/titles\/[^/]+\/subtitles(\/[^/]+(\/(approve|withdraw|retry))?)?$/

// Playback (Increment 8): start, heartbeat and end a stream, and the subtitle language (D-075).
// On-demand subtitle translation stays on the mock until its provider is chosen.
const PLAYBACK_PATH =
  /^\/(playback\/[^/]+|playback\/sessions\/[^/]+\/(heartbeat|end)|me\/playback-preferences)$/

// Movie Circles (Increment 9): the window, comments, likes, reports, reactions, blocks, the
// polling fallback, and Studio moderation of circle comments (D-077). Live channels follow:
// with this area on, `circle:` channels use the API's WebSocket.
const CIRCLES_PATH =
  /^\/(circles\/[^/]+(\/(comments|reactions|events))?|circles\/comments\/[^/]+(\/(like|report|block-author))?|me\/blocks(\/[^/]+)?|studio\/moderation\/(comments|party-messages|bans|blocked-words)(\/[^/]+)?)$/

// Watch parties (Increment 10): parties, codes, invites, the room, its chat and call, and the
// notification bell (D-080). With this area on, `party:` channels use the API's WebSocket.
const PARTIES_PATH = /^\/(parties|notifications)(\/|$)/

const REQUESTS_PATH = /^\/(requests(\/[^/]+)?|studio\/requests(\/(link|decline|reopen))?)$/

// Producer onboarding (D-101 to D-104): the open call, its Studio review, a title's online
// licence and episode stills.
const ONBOARDING_PATH =
  /^\/(producer-agreement|producer-applications(\/me|\/[^/]+\/withdraw)?|studio\/applications(\/[^/]+\/(approve|decline))?|studio\/titles\/[^/]+\/(agreement(\/terms)?|episodes\/[^/]+\/(frames|still(\/upload)?)))$/

// Monetisation (P2, D-107 to D-113): Premium, payments, premiere tickets, house ads, and their
// Studio pages. The Paystack webhook is the API's own and never called from here.
const BILLING_PATH =
  /^\/(billing\/(offers|checkout|verify|me|subscription\/cancel)|premieres\/[^/]+\/access|ads\/(banner|events)|studio\/(payments(\/[^/]+\/refund)?|titles\/[^/]+\/premiere|ads(\/[^/]+(\/(image(\/upload)?|stats))?)?))$/

// Producer payouts (P3, D-114 to D-121): bank accounts, statements, runs, ad revenue, suspicious
// watch time and the payout blocklist, all under Studio.
const PAYOUTS_PATH = /^\/studio\/payouts\//
// Producer trust (P4, D-122 to D-127): piracy reports, leak trace, takedowns, the YouTube search
// a title's watermark choice and appeals against a restriction (D-128).
const PROTECTION_PATH =
  /^\/(piracy-reports|appeals\/[^/]+$|studio\/(protection|takedowns|monitor)(\/|$)|studio\/titles\/[^/]+\/protection$)/

// Food ordering with Chowdeck (P5, D-129 to D-133): linking, tools, quotes and orders.
const FOOD_PATH = /^\/food\//

// Community (Increment 11, D-135 to D-140): groups, posts, polls, debates, the shared
// watchlist, follows, blocks and mutes, ratings and reviews, reports and their Studio queue.
// With this area on, `group:` channels use the API's WebSocket. (`/people/{slug}/titles` is
// the catalogue's; the circle and party-chat queues under /studio/moderation/ are Circles'.)
const COMMUNITY_PATH =
  /^\/(groups(\/.*)?|people(\/[^/]+\/(follow|block|mute))?|me\/safety|reports|titles\/[^/]+\/(my-review|rating|review|reviews)|studio\/moderation(\/rep_[^/]+)?)$/

// Notifications, email and web push (Increment 12, D-142 to D-146): push subscriptions, the
// email preference centre and unsubscribe links, a person's email status, and the Studio's
// view of the daily email cap. The bell itself (/notifications) stays with parties, where it
// went live; "This wasn't me" (/auth/not-me) is the auth area's.
const NOTIFY_PATH =
  /^\/(push\/(config|subscriptions(\/[^/]+)?)|email\/(preferences|unsubscribe)|me\/email-status(\/resume)?|studio\/email)$/

export function areaOf(path: string): ApiArea | null {
  const bare = path.split('?')[0] ?? path
  if (AUTH_PATH.test(bare)) return 'auth'
  if (CATALOGUE_PATH.test(bare)) return 'catalogue'
  if (UPLOADS_PATH.test(bare)) return 'uploads'
  if (SUBTITLES_PATH.test(bare)) return 'subtitles'
  if (PLAYBACK_PATH.test(bare)) return 'playback'
  if (CIRCLES_PATH.test(bare)) return 'circles'
  if (PARTIES_PATH.test(bare)) return 'parties'
  // Glow (D-087): the companion, grounded in the catalogue.
  if (bare === '/glow') return 'glow'
  // The producer dashboard (D-090).
  if (bare === '/studio/dashboard') return 'producer'
  // Film requests and the Studio demand dashboard (D-092).
  if (REQUESTS_PATH.test(bare)) return 'requests'
  if (ONBOARDING_PATH.test(bare)) return 'onboarding'
  if (BILLING_PATH.test(bare)) return 'billing'
  if (PAYOUTS_PATH.test(bare)) return 'payouts'
  if (PROTECTION_PATH.test(bare)) return 'protection'
  if (FOOD_PATH.test(bare)) return 'food'
  if (COMMUNITY_PATH.test(bare)) return 'community'
  if (NOTIFY_PATH.test(bare)) return 'notifications'
  return null
}

/** Whether a request to `path` (under /api/v1) goes to the live API. */
export function isLive(path: string): boolean {
  if (API_MODE === 'live') return true
  if (LIVE_AREAS_ENV === '') return false
  const area = areaOf(path)
  return area !== null && LIVE_AREAS.has(area)
}

/** Accounts are served by the live API (whole app live, or the auth area switched on). */
export const AUTH_LIVE = isLive('/auth/session')
/** The catalogue is served by the live API: answers then depend on the viewer's territory and
 * age limit, so server renders pass on who they render for (lib/api/server.ts). */
export const CATALOGUE_LIVE = isLive('/home')

// Set by lib/api/server.ts: the headers a server render passes on to the live API for the
// viewer it renders for (their session cookie, and with RENDER_KEY their IP and country).
type ViewerHeaders = () => Promise<Record<string, string>>
let viewerHeaders: ViewerHeaders | null = null
export function setViewerHeaders(fn: ViewerHeaders) {
  viewerHeaders = fn
}
// Some areas live and some mock: the mock needs the live identity.
const MIXED = process.env.NEXT_PUBLIC_API_MODE !== 'live' && LIVE_AREAS_ENV !== ''

// The mock origin is never contacted; it only gives Request a valid absolute URL.
const MOCK_BASE = 'http://afterglow.mock'
export const TIMEOUT_MS = 10_000

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }

  /** Field messages from a 422 VALIDATION_ERROR, keyed by the field's name. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {}
    if (!Array.isArray(this.details)) return out
    for (const d of this.details as { loc?: unknown; msg?: unknown }[]) {
      const field = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : undefined
      if (typeof field === 'string' && typeof d.msg === 'string' && !out[field]) out[field] = d.msg
    }
    return out
  }
}

/** Retry only what can succeed on a second try: network failures, timeouts and 5xx/429. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof ApiError) return err.status >= 500 || err.status === 429
  return true
}

type Params = Record<string, string | number | boolean | readonly string[] | undefined>

export function buildPath(path: string, params?: Params): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === '' || value === false) continue
    search.set(key, Array.isArray(value) ? value.join(',') : String(value))
  }
  const qs = search.toString()
  return `/api/v1${path}${qs ? `?${qs}` : ''}`
}

/** Sends a request: through the in-process mock, or over the network when `live`. */
export async function send(request: Request, live = API_MODE === 'live'): Promise<Response> {
  // The first test is a build-time constant: a live build drops the mock branch altogether,
  // and next.config.ts points the mock modules at lib/api/no-mock.ts as well (D-093).
  if (process.env.NEXT_PUBLIC_API_MODE !== 'live' && !live) {
    const { mockFetch } = await import('@/mocks/transport')
    return mockFetch(request)
  }
  return fetch(request)
}

interface SendOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  params?: Params
  body?: unknown
  idempotencyKey?: string
  signal?: AbortSignal
  /** Outlives the page (a stream ending as the tab closes). */
  keepalive?: boolean
}

export async function readError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> = {}
  try {
    body = (await response.json()) as ApiErrorBody
  } catch {
    // Non-JSON error (proxy, gateway): fall through to a generic error.
  }
  return new ApiError(
    response.status,
    body.error?.code ?? 'HTTP_ERROR',
    body.error?.message ?? `Request failed with status ${response.status}.`,
    body.error?.request_id,
    body.error?.details,
  )
}

// The live API's CSRF token (D-065): an HMAC of the session, sent in a response header and
// echoed on every change. Kept in memory only; a reload gets a fresh one from /auth/session.
let csrfToken: string | null = null
let csrfChecked = false
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function rememberCsrf(response: Response) {
  const token = response.headers.get('x-csrf-token')
  if (token) csrfToken = token
  else if (response.status === 401) csrfToken = null
}

/** Before a live change: make sure the token is known (a first change right after a reload). */
async function csrfFor(method: string): Promise<string | null> {
  if (!UNSAFE.has(method)) return null
  if (!csrfToken && !csrfChecked) {
    // Once per page: a guest has no session and so no token to fetch.
    csrfChecked = true
    try {
      const r = await fetch(`${LIVE_BASE}/api/v1/auth/session`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      rememberCsrf(r)
    } catch {
      // Offline or unreachable: the change itself will report the error.
    }
  }
  return csrfToken
}

// ---- Identity bridge (mixed mode only) ---------------------------------------------------------

const SIGNED_OUT_PATHS = /^\/(auth\/(logout|sessions\/revoke-all|password\/reset)|me)$/
let bridged: Promise<void> | null = null

async function shareIdentity(info: SessionInfo | null, roles?: StudioRole[]) {
  const m = await import('@/mocks/identity')
  m.setLiveIdentity(info, roles)
}

/** Once per page: tells the mock who is signed in on the live API, before its first answer. */
function bridgeIdentity(): Promise<void> {
  bridged ??= (async () => {
    const info = await apiRequest<SessionInfo>('/auth/session')
    let roles: StudioRole[] = []
    if (info.user) {
      roles = await apiRequest<{ roles: StudioRole[] }>('/studio/me')
        .then((r) => r.roles)
        .catch(() => [])
    }
    await shareIdentity(info, roles)
  })().catch(() => {
    bridged = null
  })
  return bridged
}

/** Keeps the mock's copy of the identity in step with live account responses. */
async function followIdentity(path: string, method: string, status: number, data: unknown) {
  const bare = path.split('?')[0] ?? path
  if (data && typeof data === 'object' && 'profiles_count' in data) {
    await shareIdentity(data as SessionInfo)
  } else if (bare === '/studio/me' && data && typeof data === 'object' && 'roles' in data) {
    const m = await import('@/mocks/identity')
    m.setLiveRoles((data as { roles: StudioRole[] }).roles)
  } else if (status === 204 && method !== 'GET' && SIGNED_OUT_PATHS.test(bare)) {
    await shareIdentity({ user: null, profile: null, profiles_count: 0 }, [])
  } else if (status === 401) {
    await shareIdentity({ user: null, profile: null, profiles_count: 0 }, [])
  }
}

export async function apiRequest<T>(path: string, options: SendOptions = {}): Promise<T> {
  const { method = 'GET', params, body, idempotencyKey, signal, keepalive } = options
  const live = isLive(path)
  // On the server (SSR) the mock answers everyone as a guest, so there is nothing to bridge.
  if (MIXED && !live && typeof window !== 'undefined') await bridgeIdentity()
  const base = live ? LIVE_BASE : MOCK_BASE
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  if (live && typeof window === 'undefined') {
    if (viewerHeaders) Object.assign(headers, await viewerHeaders())
  } else if (live) {
    const token = await csrfFor(method)
    if (token) headers['X-CSRF-Token'] = token
  }
  const request = new Request(`${base}${buildPath(path, params)}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    // The live API keeps the session in an httpOnly cookie (spec 13).
    credentials: 'include',
    keepalive,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const response = await send(request, live)
  if (live) rememberCsrf(response)
  if (!response.ok) {
    if (MIXED && live) await followIdentity(path, method, response.status, null)
    throw await readError(response)
  }
  const data = response.status === 204 ? undefined : ((await response.json()) as unknown)
  if (MIXED && live) await followIdentity(path, method, response.status, data)
  return data as T
}

export const apiGet = <T>(path: string, params?: Params, signal?: AbortSignal) =>
  apiRequest<T>(path, { params, signal })

/** A file the API makes (a statement, an export): its bytes and the name the API gave it. */
export async function apiFile(path: string): Promise<{ blob: Blob; filename: string }> {
  const live = isLive(path)
  if (MIXED && !live && typeof window !== 'undefined') await bridgeIdentity()
  const request = new Request(`${live ? LIVE_BASE : MOCK_BASE}${buildPath(path)}`, {
    credentials: 'include',
    signal: AbortSignal.timeout(TIMEOUT_MS * 3),
  })
  const response = await send(request, live)
  if (!response.ok) throw await readError(response)
  const disposition = response.headers.get('content-disposition') ?? ''
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? path.split('/').pop() ?? 'file'
  return { blob: await response.blob(), filename }
}

const post = <T>(path: string, body: unknown = {}, idempotencyKey?: string) =>
  apiRequest<T>(path, { method: 'POST', body, idempotencyKey })

export const api = {
  home: (signal?: AbortSignal) => apiGet<HomeFeed>('/home', undefined, signal),
  facets: (signal?: AbortSignal) => apiGet<Facets>('/catalogue/facets', undefined, signal),
  titles: (query: TitleQuery & { ids?: readonly string[] }, signal?: AbortSignal) =>
    apiGet<Page<TitleSummary>>('/titles', { ...query }, signal),
  title: (id: string, signal?: AbortSignal) =>
    apiGet<TitleDetail>(`/titles/${encodeURIComponent(id)}`, undefined, signal),
  similar: (id: string, signal?: AbortSignal) =>
    apiGet<Page<TitleSummary>>(`/titles/${encodeURIComponent(id)}/similar`, undefined, signal),
  reviews: (id: string, signal?: AbortSignal) =>
    apiGet<Page<Review>>(`/titles/${encodeURIComponent(id)}/reviews`, undefined, signal),
  search: (q: string, limit?: number, signal?: AbortSignal) =>
    apiGet<SearchResults>('/search', { q, limit }, signal),
  popularSearches: (signal?: AbortSignal) =>
    apiGet<PopularSearches>('/search/popular', undefined, signal),
  personTitles: (slug: string, signal?: AbortSignal) =>
    apiGet<Page<TitleSummary>>(`/people/${encodeURIComponent(slug)}/titles`, undefined, signal),
  // POST: starting playback takes one of the account's streams (D-075).
  playback: (
    id: string,
    episodeId?: string | null,
    signal?: AbortSignal,
    engine: 'mse' | 'native' = 'mse',
    partyId: string | null = null,
  ) =>
    apiRequest<PlaybackSession>(`/playback/${encodeURIComponent(id)}`, {
      method: 'POST',
      // In a party, a premiere seat the host bought counts as a ticket (D-112).
      body: { episode_id: episodeId ?? null, engine, party_id: partyId },
      signal,
    }),
  playbackHeartbeat: (
    sessionId: string,
    body: { key: string; position_sec: number; playing: boolean; qoe: QoeBatch | null },
  ) =>
    apiRequest<PlaybackHeartbeat>(`/playback/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
      method: 'POST',
      body,
    }),
  /** Sent as the page goes: a beacon on the live API (text/plain, so no preflight can hold it
   * back; the session key in the body is the proof), else a keepalive request. */
  playbackEnd: (
    sessionId: string,
    body: { key: string; position_sec: number | null; qoe: QoeBatch | null },
  ) => {
    const path = `/playback/sessions/${encodeURIComponent(sessionId)}/end`
    if (isLive(path) && typeof navigator !== 'undefined' && 'sendBeacon' in navigator) {
      const beacon = new Blob([JSON.stringify(body)], { type: 'text/plain;charset=UTF-8' })
      if (navigator.sendBeacon(`${LIVE_BASE}${buildPath(path)}`, beacon)) return Promise.resolve()
    }
    return apiRequest<void>(path, { method: 'POST', body, keepalive: true })
  },
  setPlaybackPreferences: (body: { subtitle_language: string | null }) =>
    apiRequest<{ subtitle_language: string | null }>('/me/playback-preferences', {
      method: 'PUT',
      body,
    }),
  translateSubtitles: (id: string, language: string, signal?: AbortSignal) =>
    apiGet<SubtitleTranslation>(
      `/playback/${encodeURIComponent(id)}/subtitles/${encodeURIComponent(language)}`,
      undefined,
      signal,
    ),

  // Accounts (spec 8.1, 8.2). Mock mode keeps them in this browser (D-039).
  session: (signal?: AbortSignal) => apiGet<SessionInfo>('/auth/session', undefined, signal),
  // Always "check your email", whether or not the address has an account (D-066).
  signup: (body: { email: string; password: string; display_name: string; next?: string }) =>
    post<{ status: 'check_email'; email: string }>('/auth/signup', body),
  // `challenge`: a Turnstile answer, needed after repeated failures (CHALLENGE_REQUIRED).
  login: (body: { email: string; password: string; challenge?: string }) =>
    post<SessionInfo>('/auth/login', body),
  logout: () => post<void>('/auth/logout'),
  googleMock: (body: { email: string; name: string }) =>
    post<SessionInfo>('/auth/google/mock', body),
  verifyEmail: (token: string) => post<SessionInfo>('/auth/verify', { token }),
  resendVerification: () => post<void>('/auth/verify/resend'),
  restoreAccount: (token: string) => post<void>('/auth/restore', { token }),
  forgotPassword: (email: string) => post<void>('/auth/password/forgot', { email }),
  resetPassword: (token: string, password: string) =>
    post<void>('/auth/password/reset', { token, password }),
  previewOutbox: (email: string) =>
    apiGet<{
      items: { id: string; subject: string; text: string; link: string; sent_at: string }[]
    }>('/dev/outbox', { email }),
  profiles: () => apiGet<{ items: Profile[] }>('/profiles'),
  createProfile: (body: Partial<Profile>) => post<Profile>('/profiles', body),
  updateProfile: (id: string, body: Partial<Profile>) =>
    apiRequest<Profile>(`/profiles/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteProfile: (id: string) =>
    apiRequest<void>(`/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  selectProfile: (id: string) => post<SessionInfo>(`/profiles/${encodeURIComponent(id)}/select`),
  library: (signal?: AbortSignal) => apiGet<Library>('/me/library', undefined, signal),
  putWatchlist: (items: WatchlistItem[]) =>
    apiRequest<Library>('/me/watchlist', { method: 'PUT', body: { items } }),
  putProgress: (record: ProgressRecord) =>
    apiRequest<Library>('/me/progress', { method: 'PUT', body: record }),
  deleteProgress: (titleId: string) =>
    apiRequest<Library>(`/me/progress/${encodeURIComponent(titleId)}`, { method: 'DELETE' }),
  mergeGuest: (guest: Library, idempotencyKey: string) =>
    post<Library>('/me/merge-guest', guest, idempotencyKey),
  // Account settings and management (spec 8.15).
  settings: (signal?: AbortSignal) => apiGet<AccountSettings>('/me/settings', undefined, signal),
  putSettings: (settings: AccountSettings) =>
    apiRequest<AccountSettings>('/me/settings', { method: 'PUT', body: settings }),
  changePassword: (current: string, password: string) =>
    post<void>('/auth/password/change', { current, password }),
  sessions: (signal?: AbortSignal) =>
    apiGet<{ items: DeviceSession[] }>('/auth/sessions', undefined, signal),
  signOutEverywhere: () => post<void>('/auth/sessions/revoke-all'),
  exportData: () => apiGet<AccountExport>('/me/export'),
  // Deleted 7 days later unless the emailed link keeps it (D-066).
  deleteAccount: (email: string, password: string) =>
    apiRequest<{ delete_after: string }>('/me', { method: 'DELETE', body: { email, password } }),
}
