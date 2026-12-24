// Typed /api/v1 client. One code path for both modes:
// - mock (default until the backend modules land): requests resolve in-process against the MSW
//   handlers, loaded lazily so they never weigh on the first-route bundle;
// - live: requests go to NEXT_PUBLIC_API_URL over the network with a timeout.
import type {
  AccountExport,
  AccountSettings,
  ApiErrorBody,
  DeviceSession,
  Facets,
  HomeFeed,
  Library,
  Page,
  PlaybackSession,
  Profile,
  ProgressRecord,
  SessionInfo,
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
// The mock origin is never contacted; it only gives Request a valid absolute URL.
const MOCK_BASE = 'http://afterglow.mock'
const TIMEOUT_MS = 10_000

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

/** Sends a request: through the in-process mock in mock mode, else over the network. */
export async function send(request: Request): Promise<Response> {
  if (API_MODE === 'mock') {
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
}

async function readError(response: Response): Promise<ApiError> {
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

export async function apiRequest<T>(path: string, options: SendOptions = {}): Promise<T> {
  const { method = 'GET', params, body, idempotencyKey, signal } = options
  const base = API_MODE === 'mock' ? MOCK_BASE : LIVE_BASE
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const request = new Request(`${base}${buildPath(path, params)}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    // The live API keeps the session in an httpOnly cookie (spec 13).
    credentials: 'include',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const response = await send(request)
  if (!response.ok) throw await readError(response)
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const apiGet = <T>(path: string, params?: Params, signal?: AbortSignal) =>
  apiRequest<T>(path, { params, signal })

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
  playback: (id: string, episodeId?: string | null, signal?: AbortSignal) =>
    apiGet<PlaybackSession>(
      `/playback/${encodeURIComponent(id)}`,
      { episode_id: episodeId ?? undefined },
      signal,
    ),
  translateSubtitles: (id: string, language: string, signal?: AbortSignal) =>
    apiGet<SubtitleTranslation>(
      `/playback/${encodeURIComponent(id)}/subtitles/${encodeURIComponent(language)}`,
      undefined,
      signal,
    ),

  // Accounts (spec 8.1, 8.2). Mock mode keeps them in this browser (D-039).
  session: (signal?: AbortSignal) => apiGet<SessionInfo>('/auth/session', undefined, signal),
  signup: (body: { email: string; password: string; display_name: string }) =>
    post<SessionInfo>('/auth/signup', body),
  login: (body: { email: string; password: string }) => post<SessionInfo>('/auth/login', body),
  logout: () => post<void>('/auth/logout'),
  googleMock: (body: { email: string; name: string }) =>
    post<SessionInfo>('/auth/google/mock', body),
  verifyEmail: (token: string) => post<SessionInfo>('/auth/verify', { token }),
  resendVerification: () => post<void>('/auth/verify/resend'),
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
  deleteAccount: (email: string, password: string) =>
    apiRequest<void>('/me', { method: 'DELETE', body: { email, password } }),
}
