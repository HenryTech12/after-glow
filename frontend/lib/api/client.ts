// Typed /api/v1 client. One code path for both modes:
// - mock (default until the backend modules land): requests resolve in-process against the MSW
//   handlers, loaded lazily so they never weigh on the first-route bundle;
// - live: requests go to NEXT_PUBLIC_API_URL over the network with a timeout.
import type {
  ApiErrorBody,
  Facets,
  HomeFeed,
  Page,
  PlaybackSession,
  Review,
  SearchResults,
  SubtitleTranslation,
  TitleDetail,
  TitleQuery,
  TitleSummary,
} from './types'

export type ApiMode = 'mock' | 'live'

export const API_MODE: ApiMode = process.env.NEXT_PUBLIC_API_MODE === 'live' ? 'live' : 'mock'
const LIVE_BASE = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000').replace(/\/$/, '')
// The mock origin is never contacted; it only gives Request a valid absolute URL.
const MOCK_BASE = 'http://afterglow.mock'
const TIMEOUT_MS = 10_000

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message)
    this.name = 'ApiError'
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

async function send(request: Request): Promise<Response> {
  if (API_MODE === 'mock') {
    const { mockFetch } = await import('@/mocks/transport')
    return mockFetch(request)
  }
  return fetch(request)
}

export async function apiGet<T>(path: string, params?: Params, signal?: AbortSignal): Promise<T> {
  const base = API_MODE === 'mock' ? MOCK_BASE : LIVE_BASE
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const request = new Request(`${base}${buildPath(path, params)}`, {
    headers: { Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const response = await send(request)
  if (!response.ok) {
    let body: Partial<ApiErrorBody> = {}
    try {
      body = (await response.json()) as ApiErrorBody
    } catch {
      // Non-JSON error (proxy, gateway): fall through to a generic error.
    }
    throw new ApiError(
      response.status,
      body.error?.code ?? 'HTTP_ERROR',
      body.error?.message ?? `Request failed with status ${response.status}.`,
      body.error?.request_id,
    )
  }
  return (await response.json()) as T
}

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
    apiGet<{ items: { query: string }[] }>('/search/popular', undefined, signal),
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
}
