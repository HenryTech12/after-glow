// MSW request handlers implementing the /api/v1 contract (lib/api/types.ts) over the seed
// catalogue. They run in-process through mocks/transport.ts (see DECISIONS D-028), and the same
// handlers can be mounted in a Node test server or a service worker unchanged.
import { http, HttpResponse } from 'msw'

import type {
  ApiErrorBody,
  PlaybackSession,
  SortOrder,
  SubtitleTranslation,
  TitleKind,
  TitleQuery,
} from '../lib/api/types.ts'
import {
  POPULAR_SEARCHES,
  QueryError,
  facets,
  findTitle,
  homeFeed,
  queryTitles,
  reviewsFor,
  search,
  similarTitles,
  titlesWithPerson,
} from './data/catalogue.ts'
import {
  changePassword,
  createProfile,
  deleteAccount,
  exportData,
  getSettings,
  listSessions,
  putSettings,
  signOutEverywhere,
  deleteProfile,
  deleteProgress,
  forgotPassword,
  getLibrary,
  googleMock,
  listProfiles,
  login,
  logout,
  mergeGuest,
  outboxFor,
  putProgress,
  putWatchlist,
  resendVerification,
  resetPassword,
  selectProfile,
  sessionInfo,
  signup,
  updateProfile,
  verifyEmail,
  viewer,
} from './data/accounts.ts'
import { MockError } from './data/errors.ts'
import { playbackSession, requestTranslation } from './data/playback.ts'

const API = '*/api/v1'
let requestCounter = 0

export function errorResponse(status: number, code: string, message: string, details?: unknown) {
  const body: ApiErrorBody = {
    error: { code, message, request_id: `req_mock_${(++requestCounter).toString(36)}`, details },
  }
  return HttpResponse.json(body, { status })
}

class ParamError extends Error {}

function intParam(url: URL, name: string, min: number, max: number): number | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ParamError(`${name} must be a number from ${min} to ${max}.`)
  }
  return n
}

function oneOf<T extends string>(url: URL, name: string, allowed: readonly T[]): T | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new ParamError(`${name} must be one of: ${allowed.join(', ')}.`)
  }
  return raw as T
}

function str(url: URL, name: string): string | undefined {
  const raw = url.searchParams.get(name)
  return raw ? raw.slice(0, 64) : undefined
}

const KINDS: readonly TitleKind[] = ['movie', 'series']
const SORTS: readonly SortOrder[] = ['popular', 'newest', 'rating', 'title']

function parseTitleQuery(url: URL): TitleQuery & { ids?: string[] } {
  const ids = url.searchParams.get('ids')
  return {
    kind: oneOf(url, 'kind', KINDS),
    sort: oneOf(url, 'sort', SORTS),
    genre: str(url, 'genre'),
    country: str(url, 'country'),
    language: str(url, 'language'),
    mood: str(url, 'mood'),
    subtitles: str(url, 'subtitles'),
    year_from: intParam(url, 'year_from', 1900, 2100),
    year_to: intParam(url, 'year_to', 1900, 2100),
    min_rating: intParam(url, 'min_rating', 0, 5),
    max_runtime: intParam(url, 'max_runtime', 1, 600),
    limit: intParam(url, 'limit', 1, 50),
    cursor: url.searchParams.get('cursor') ?? undefined,
    ids: ids ? ids.split(',').filter(Boolean).slice(0, 50) : undefined,
  }
}

function guard(run: () => Response): Response {
  try {
    return run()
  } catch (err) {
    if (err instanceof ParamError) return errorResponse(422, 'VALIDATION_ERROR', err.message)
    if (err instanceof QueryError) return errorResponse(400, err.code, err.message)
    throw err
  }
}

const notFound = () => errorResponse(404, 'TITLE_NOT_FOUND', 'We could not find that title.')

function playback(run: () => PlaybackSession | SubtitleTranslation) {
  return respond(run)
}

/** Runs a handler body and answers MockErrors in the error contract; `undefined` → 204. */
async function respond(run: () => unknown): Promise<Response> {
  try {
    const result = await run()
    return result === undefined
      ? new HttpResponse(null, { status: 204 })
      : HttpResponse.json(result)
  } catch (err) {
    if (err instanceof MockError)
      return errorResponse(err.status, err.code, err.message, err.details)
    throw err
  }
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export const handlers = [
  http.get(`${API}/home`, () => HttpResponse.json(homeFeed())),

  http.get(`${API}/catalogue/facets`, () => HttpResponse.json(facets())),

  http.get(`${API}/titles`, ({ request }) =>
    guard(() => HttpResponse.json(queryTitles(parseTitleQuery(new URL(request.url))))),
  ),

  http.get(`${API}/titles/:id`, ({ params }) => {
    const title = findTitle(String(params.id))
    return title ? HttpResponse.json(title) : notFound()
  }),

  http.get(`${API}/titles/:id/similar`, ({ params }) => {
    const id = String(params.id)
    if (!findTitle(id)) return notFound()
    return HttpResponse.json({ items: similarTitles(id), next_cursor: null })
  }),

  http.get(`${API}/titles/:id/reviews`, ({ params }) => {
    const id = String(params.id)
    if (!findTitle(id)) return notFound()
    return HttpResponse.json({ items: reviewsFor(id), next_cursor: null })
  }),

  http.get(`${API}/search`, ({ request }) =>
    guard(() => {
      const url = new URL(request.url)
      const limit = intParam(url, 'limit', 1, 50)
      return HttpResponse.json(search(url.searchParams.get('q') ?? '', limit))
    }),
  ),

  http.get(`${API}/search/popular`, () =>
    HttpResponse.json({ items: POPULAR_SEARCHES.map((query) => ({ query })) }),
  ),

  http.get(`${API}/people/:slug/titles`, ({ params }) =>
    HttpResponse.json({ items: titlesWithPerson(String(params.slug)), next_cursor: null }),
  ),

  http.get(`${API}/playback/:id`, ({ params, request }) => {
    const title = findTitle(String(params.id))
    if (!title) return notFound()
    const episode = new URL(request.url).searchParams.get('episode_id')
    return playback(() => playbackSession(title, episode || null, Date.now(), viewer()))
  }),

  http.get(`${API}/playback/:id/subtitles/:lang`, ({ params }) => {
    const title = findTitle(String(params.id))
    if (!title) return notFound()
    return playback(() => requestTranslation(title, String(params.lang)))
  }),

  // Accounts (D-039).
  http.get(`${API}/auth/session`, () => respond(sessionInfo)),
  http.post(`${API}/auth/signup`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => signup(body))
  }),
  http.post(`${API}/auth/login`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => login(body))
  }),
  http.post(`${API}/auth/logout`, () => respond(logout)),
  http.post(`${API}/auth/google/mock`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => googleMock(body))
  }),
  http.post(`${API}/auth/verify`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => verifyEmail(body))
  }),
  http.post(`${API}/auth/verify/resend`, () => respond(resendVerification)),
  http.post(`${API}/auth/password/forgot`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => forgotPassword(body))
  }),
  http.post(`${API}/auth/password/reset`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => resetPassword(body))
  }),
  // Preview only: mock mode sends no email, so the "inbox" is readable here. Not in the real API.
  http.get(`${API}/dev/outbox`, ({ request }) =>
    respond(() => ({ items: outboxFor(new URL(request.url).searchParams.get('email')) })),
  ),

  http.get(`${API}/profiles`, () => respond(() => ({ items: listProfiles() }))),
  http.post(`${API}/profiles`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => createProfile(body))
  }),
  http.patch(`${API}/profiles/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => updateProfile(String(params.id), body))
  }),
  http.delete(`${API}/profiles/:id`, ({ params }) =>
    respond(() => deleteProfile(String(params.id))),
  ),
  http.post(`${API}/profiles/:id/select`, ({ params }) =>
    respond(() => selectProfile(String(params.id))),
  ),

  http.get(`${API}/me/library`, () => respond(getLibrary)),
  http.put(`${API}/me/watchlist`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => putWatchlist(body))
  }),
  http.put(`${API}/me/progress`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => putProgress(body))
  }),
  http.delete(`${API}/me/progress/:id`, ({ params }) =>
    respond(() => deleteProgress(String(params.id))),
  ),
  http.post(`${API}/me/merge-guest`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => mergeGuest(request.headers.get('Idempotency-Key'), body))
  }),

  http.get(`${API}/me/settings`, () => respond(getSettings)),
  http.put(`${API}/me/settings`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => putSettings(body))
  }),
  http.post(`${API}/auth/password/change`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => changePassword(body))
  }),
  http.get(`${API}/auth/sessions`, () => respond(() => ({ items: listSessions() }))),
  http.post(`${API}/auth/sessions/revoke-all`, () => respond(signOutEverywhere)),
  http.get(`${API}/me/export`, () => respond(exportData)),
  http.delete(`${API}/me`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => deleteAccount(body))
  }),
]
