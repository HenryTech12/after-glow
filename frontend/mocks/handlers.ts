// MSW request handlers implementing the /api/v1 contract (lib/api/types.ts) over the seed
// catalogue. They run in-process through mocks/transport.ts (see DECISIONS D-028), and the same
// handlers can be mounted in a Node test server or a service worker unchanged.
import { http, HttpResponse } from 'msw'

import type {
  AdEvent,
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
  restoreAccount,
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
import {
  acceptInvite,
  answerRequest,
  cancelParty,
  createParty,
  declineInvite,
  endParty,
  getParty,
  homeParties,
  invitePeople,
  joinWithCode,
  leaveParty,
  listMessages,
  listNotifications,
  unreadNotifications,
  listParties,
  listPartyPeople,
  deleteMessage,
  reportMessage,
  blockMessageAuthor,
  callToken,
  setCamera,
  callMute,
  callMuteAll,
  listPeople,
  markNotificationsRead,
  moderatePartyMessage,
  partyModerationQueue,
  postMessage,
  react,
  regenerateCode,
  removeMember,
  setFollowing,
  setMemberMuted,
  setPlayback,
  setReminder,
  transferHost,
  updateParty,
  watchAgain,
} from './data/social.ts'
import {
  addBlockedWord,
  addReactions,
  banAuthor,
  blockAuthor,
  circleWindow,
  deleteComment,
  liftBan,
  likeComment,
  listBans,
  listBlockedWords,
  listBlocks,
  moderate,
  moderationQueue,
  postComment,
  removeBlockedWord,
  reportComment,
  testBlockedWords,
  unblock,
} from './data/circles.ts'
import { createClip, deleteClip, getClip, myClips } from './data/clips.ts'
import {
  accountReviews,
  createGroup,
  createPost,
  debateReplies,
  deletePost,
  deleteReview,
  getGroup,
  groupWatchlist,
  joinGroup,
  leaveGroup,
  listGroups,
  listMembers,
  listPosts,
  listSafety,
  myReview,
  regenerateInvite,
  removeMember as removeGroupMember,
  replyDebate,
  report,
  saveReview,
  setGroupWatchlist,
  setMemberRole,
  setRating,
  setSafety,
  voteDebate,
  votePoll,
} from './data/community.ts'
import {
  createDownload,
  deleteDownload,
  downloadOptions,
  listDownloads,
  renewDownload,
} from './data/downloads.ts'
import { glow } from './data/glow.ts'
import { publish } from './realtime.ts'
import {
  heartbeat,
  playbackSession,
  requestTranslation,
  subtitlePreference,
} from './data/playback.ts'

const API = '*/api/v1'

// Studio's mock loads only when Studio calls it, so viewers' pages do not carry it.
const studioMock = () => import('./data/studio.ts')
// Push and email (Increment 12): only settings, the preference centre and the Studio use it.
const notifyMock = () => import('./data/notify.ts')
// Film requests (D-092): loaded the first time someone asks for a film or opens the demand page.
const requestsMock = () => import('./data/requests.ts')
// Monetisation (P2): loaded by the first billing, premiere, ad or playback call.
const billingMock = () => import('./data/billing.ts')
// Producer payouts (P3): loaded by the first payouts call in Studio.
const payoutsMock = () => import('./data/payouts.ts')
// Producer trust (P4): loaded by the first playback, report or Studio protection call.
const protectionMock = () => import('./data/protection.ts')
const foodMock = () => import('./data/food.ts')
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
async function respond(run: () => unknown, status = 200): Promise<Response> {
  try {
    const result = await run()
    return result === undefined
      ? new HttpResponse(null, { status: 204 })
      : HttpResponse.json(result, { status })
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
    return HttpResponse.json({
      items: [...accountReviews(id), ...reviewsFor(id)],
      next_cursor: null,
    })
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

  http.post(`${API}/playback/:id`, async ({ params, request }) => {
    const title = findTitle(String(params.id))
    if (!title) return notFound()
    const body = (await request.json().catch(() => ({}))) as {
      episode_id?: string | null
      party_id?: string | null
    }
    const billing = await billingMock()
    const protection = await protectionMock()
    return respond(() => {
      const who = viewer()
      const session = playbackSession(title, body.episode_id || null, Date.now(), who)
      // The premiere gate and the plan, after the title's own rules (D-110 to D-112).
      const premiereLive = billing.premiereGate(title.id, body.party_id ?? null)
      if (premiereLive && protection.premiereBlocked()) {
        throw new MockError(
          403,
          'PREMIERE_BLOCKED',
          'This account can’t watch premieres. Contact support if you think this is a mistake.',
        )
      }
      const ent = billing.entitlements()
      const fromStart = session.resume_position_sec == null
      const ad = fromStart && !body.party_id ? billing.preroll(who ? who.user.id : 'guest') : null
      return {
        ...session,
        renditions: session.renditions.filter((r) => r.height <= ent.max_height),
        max_height: ent.max_height,
        premium: ent.premium,
        ad,
        // A premiere or a title its producer protects: a code over the picture (D-122).
        watermark: protection.issueWatermark(title.id, session.session_id, premiereLive),
      }
    })
  }),

  http.post(`${API}/playback/sessions/:id/heartbeat`, () => respond(() => heartbeat())),
  http.post(`${API}/playback/sessions/:id/end`, () => respond(() => undefined, 204)),

  http.put(`${API}/me/playback-preferences`, async ({ request }) => {
    const who = viewer()
    if (!who) return errorResponse(401, 'AUTH_REQUIRED', 'Sign in to save this.')
    const body = (await request.json()) as { subtitle_language: string | null }
    subtitlePreference.set(who.profile?.id ?? '', body.subtitle_language)
    return HttpResponse.json({ subtitle_language: body.subtitle_language })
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
    return respond(() => signup(body), 202)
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
  http.post(`${API}/auth/restore`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => restoreAccount(body))
  }),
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
  // The modules that keep someone's data load first, so their records are in the export.
  http.get(`${API}/me/export`, () =>
    respond(async () => {
      await Promise.all([
        billingMock(),
        payoutsMock(),
        protectionMock(),
        foodMock(),
        requestsMock(),
      ])
      return exportData()
    }),
  ),
  http.delete(`${API}/me`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => deleteAccount(body), 202)
  }),

  // ---- People, watch parties, notifications (D-042) ----
  http.get(`${API}/people`, () => respond(() => ({ items: listPeople() }))),
  http.put(`${API}/people/:id/follow`, ({ params }) =>
    respond(() => setFollowing(String(params.id), true)),
  ),
  http.delete(`${API}/people/:id/follow`, ({ params }) =>
    respond(() => setFollowing(String(params.id), false)),
  ),
  http.get(`${API}/parties`, ({ request }) =>
    respond(() => ({ items: listParties(new URL(request.url).searchParams.get('tab') ?? 'live') })),
  ),
  http.get(`${API}/parties/home`, () => respond(homeParties)),
  http.get(`${API}/parties/people`, () => respond(() => ({ items: listPartyPeople() }))),
  http.post(`${API}/parties`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => createParty(body))
  }),
  http.post(`${API}/parties/join`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => joinWithCode(body, request.headers.get('Idempotency-Key')))
  }),
  http.get(`${API}/parties/:id`, ({ params }) => respond(() => getParty(String(params.id)))),
  http.patch(`${API}/parties/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => updateParty(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/invite`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => invitePeople(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/accept`, ({ params }) =>
    respond(() => acceptInvite(String(params.id))),
  ),
  http.post(`${API}/parties/:id/decline`, ({ params }) =>
    respond(() => declineInvite(String(params.id))),
  ),
  http.put(`${API}/parties/:id/reminder`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => setReminder(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/leave`, ({ params }) =>
    respond(() => leaveParty(String(params.id))),
  ),
  http.post(`${API}/parties/:id/code`, ({ params }) =>
    respond(() => regenerateCode(String(params.id))),
  ),
  http.post(`${API}/parties/:id/transfer`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => transferHost(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/cancel`, ({ params }) =>
    respond(() => cancelParty(String(params.id))),
  ),
  http.post(`${API}/parties/:id/end`, ({ params }) => respond(() => endParty(String(params.id)))),
  http.post(`${API}/parties/:id/watch-again`, ({ params }) =>
    respond(() => watchAgain(String(params.id))),
  ),
  http.delete(`${API}/parties/:id/members/:member`, ({ params }) =>
    respond(() => removeMember(String(params.id), String(params.member))),
  ),
  http.put(`${API}/parties/:id/members/:member/mute`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => setMemberMuted(String(params.id), String(params.member), body))
  }),
  http.post(`${API}/parties/:id/requests/:user/:answer`, ({ params }) =>
    respond(() =>
      answerRequest(String(params.id), String(params.user), params.answer === 'approve'),
    ),
  ),
  http.put(`${API}/parties/:id/playback`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => {
      const playback = setPlayback(String(params.id), body)
      publish({ type: 'sync', channel: `party:${String(params.id)}`, playback, by: 'host' })
      return playback
    })
  }),
  http.get(`${API}/parties/:id/messages`, ({ params }) =>
    respond(() => ({ items: listMessages(String(params.id)) })),
  ),
  http.post(`${API}/parties/:id/messages`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => {
      const message = postMessage(String(params.id), body)
      publish({ type: 'chat', channel: `party:${String(params.id)}`, message })
      return message
    })
  }),
  http.post(`${API}/parties/:id/reactions`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => {
      react(String(params.id), body)
      publish({
        type: 'reaction',
        channel: `party:${String(params.id)}`,
        emoji: String(body.emoji),
        by: 'me',
      })
    })
  }),
  http.delete(`${API}/parties/:id/messages/:message`, ({ params }) =>
    respond(() => deleteMessage(String(params.id), String(params.message)), 204),
  ),
  http.post(`${API}/parties/:id/messages/:message/report`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => reportMessage(String(params.id), String(params.message), body), 204)
  }),
  http.post(`${API}/parties/:id/messages/:message/block-author`, ({ params }) =>
    respond(() => blockMessageAuthor(String(params.id), String(params.message))),
  ),
  http.post(`${API}/parties/:id/call/token`, ({ params }) =>
    respond(() => callToken(String(params.id))),
  ),
  http.put(`${API}/parties/:id/call/camera`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => setCamera(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/call/mute`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => callMute(String(params.id), body))
  }),
  http.post(`${API}/parties/:id/call/mute-all`, ({ params }) =>
    respond(() => callMuteAll(String(params.id))),
  ),
  http.get(`${API}/notifications`, () => respond(listNotifications)),
  http.get(`${API}/notifications/unread`, () => respond(unreadNotifications)),
  http.post(`${API}/notifications/read`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => markNotificationsRead(body))
  }),

  // ---- Web push and email (Increment 12, D-142 to D-146) ----
  http.get(`${API}/push/config`, async () => {
    const m = await notifyMock()
    return respond(m.pushConfig)
  }),
  http.get(`${API}/push/subscriptions`, async ({ request }) => {
    const m = await notifyMock()
    return respond(() => m.listPush(new URL(request.url).searchParams.get('endpoint')))
  }),
  http.post(`${API}/push/subscriptions`, async ({ request }) => {
    const [m, body] = await Promise.all([notifyMock(), jsonBody(request)])
    return respond(() => m.subscribePush(body))
  }),
  http.delete(`${API}/push/subscriptions`, async ({ request }) => {
    const [m, body] = await Promise.all([notifyMock(), jsonBody(request)])
    return respond(() => m.unsubscribePush(body))
  }),
  http.delete(`${API}/push/subscriptions/:id`, async ({ params }) => {
    const m = await notifyMock()
    return respond(() => m.removePush(String(params.id)))
  }),
  http.get(`${API}/email/preferences`, async ({ request }) => {
    const m = await notifyMock()
    return respond(() => m.emailPrefs(new URL(request.url).searchParams.get('token')))
  }),
  http.put(`${API}/email/preferences`, async ({ request }) => {
    const [m, body] = await Promise.all([notifyMock(), jsonBody(request)])
    return respond(() => m.saveEmailPrefs(new URL(request.url).searchParams.get('token'), body))
  }),
  http.post(`${API}/email/unsubscribe`, async ({ request }) => {
    const m = await notifyMock()
    return respond(() => m.unsubscribeEmail(new URL(request.url).searchParams.get('token')))
  }),
  http.get(`${API}/me/email-status`, async () => {
    const m = await notifyMock()
    return respond(m.emailStatus)
  }),
  http.post(`${API}/me/email-status/resume`, async () => {
    const m = await notifyMock()
    return respond(m.resumeEmail)
  }),
  http.get(`${API}/studio/email`, async () => {
    const m = await notifyMock()
    return respond(m.studioEmail)
  }),
  http.post(`${API}/auth/not-me`, async ({ request }) => {
    const [m, body] = await Promise.all([notifyMock(), jsonBody(request)])
    return respond(() => m.notMe(body))
  }),
  // Preview only: the links an email would carry, since the preview sends none.
  http.get(`${API}/dev/email-link`, async ({ request }) => {
    const m = await notifyMock()
    return respond(() => m.devEmailLink(new URL(request.url).searchParams.get('scope')))
  }),
  http.get(`${API}/dev/not-me-link`, async () => {
    const m = await notifyMock()
    return respond(m.devNotMeLink)
  }),
  http.post(`${API}/dev/email-suppress`, async ({ request }) => {
    const [m, body] = await Promise.all([notifyMock(), jsonBody(request)])
    return respond(() => m.devSuppress(typeof body.reason === 'string' ? body.reason : null))
  }),

  // ---- Movie Circles (D-043) ----
  http.get(`${API}/circles/:title`, ({ params, request }) => {
    const q = new URL(request.url).searchParams
    return respond(() =>
      circleWindow(String(params.title), {
        to: Number(q.get('to')),
        from: q.has('from') ? Number(q.get('from')) : undefined,
        thread: q.get('thread') ?? undefined,
        episode_id: q.get('episode_id'),
        all: q.get('all') === 'true',
        finished: q.get('finished') === 'true',
      }),
    )
  }),
  // Mock realtime is in-browser and never drops, so the polling fallback has nothing to add.
  http.get(`${API}/circles/:title/events`, () =>
    respond(() => ({ events: [], last_event_id: '0-0', gap: false, viewers: 0 })),
  ),
  http.post(`${API}/circles/comments/:id/report`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => reportComment(String(params.id), body), 204)
  }),
  http.post(`${API}/circles/comments/:id/block-author`, ({ params }) =>
    respond(() => blockAuthor(String(params.id))),
  ),
  http.get(`${API}/me/blocks`, () => respond(listBlocks)),
  http.delete(`${API}/me/blocks/:id`, ({ params }) =>
    respond(() => unblock(String(params.id)), 204),
  ),
  http.post(`${API}/circles/:title/comments`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => {
      const comment = postComment(String(params.title), body)
      if (comment.visibility !== 'private') {
        publish({ type: 'comment', channel: `circle:${comment.title_id}`, comment })
      }
      return comment
    })
  }),
  http.put(`${API}/circles/comments/:id/like`, ({ params }) =>
    respond(() => likeComment(String(params.id), true)),
  ),
  http.delete(`${API}/circles/comments/:id/like`, ({ params }) =>
    respond(() => likeComment(String(params.id), false)),
  ),
  http.delete(`${API}/circles/comments/:id`, ({ params }) =>
    respond(() => {
      const titleId = deleteComment(String(params.id))
      publish({ type: 'removed', channel: `circle:${titleId}`, comment_id: String(params.id) })
    }, 204),
  ),
  http.post(`${API}/circles/:title/reactions`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => addReactions(String(params.title), body), 204)
  }),

  // Studio moderation (D-077): moderators and admins only; every action audit-logged.
  http.get(`${API}/studio/moderation/comments`, ({ request }) => {
    const state = new URL(request.url).searchParams.get('state') ?? 'open'
    return respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      return moderationQueue(state === 'held' || state === 'hidden' ? state : 'open')
    })
  }),
  http.post(`${API}/studio/moderation/comments/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      const item = moderate(String(params.id), body)
      studio.requireStudioRole('moderator', `circle.comment.${String(body.action)}`, item.id)
      if (item.status === 'hidden') {
        publish({ type: 'removed', channel: `circle:${item.title_id}`, comment_id: item.id })
      }
      return item
    })
  }),
  // Party chat that people reported (D-084): the same queue, the same roles and audit log.
  http.get(`${API}/studio/moderation/party-messages`, ({ request }) => {
    const state = new URL(request.url).searchParams.get('state') ?? 'open'
    return respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      return partyModerationQueue(state === 'held' || state === 'hidden' ? state : 'open')
    })
  }),
  http.post(`${API}/studio/moderation/party-messages/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      const { item, removed } = moderatePartyMessage(String(params.id), body)
      studio.requireStudioRole('moderator', `party.message.${String(body.action)}`, item.id)
      if (removed) {
        publish({ type: 'chat_removed', channel: `party:${item.party_id}`, message_id: item.id })
      }
      return item
    })
  }),
  http.get(`${API}/studio/moderation/bans`, () =>
    respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      return listBans()
    }),
  ),
  http.post(`${API}/studio/moderation/bans`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      const ban = banAuthor(body)
      studio.requireStudioRole('moderator', 'circle.ban', ban.name)
      return ban
    }, 201)
  }),
  http.delete(`${API}/studio/moderation/bans/:id`, ({ params }) =>
    respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      liftBan(String(params.id))
      studio.requireStudioRole('moderator', 'circle.unban', String(params.id))
    }, 204),
  ),

  http.get(`${API}/studio/moderation/blocked-words`, () =>
    respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      return listBlockedWords()
    }),
  ),
  http.post(`${API}/studio/moderation/blocked-words/test`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      return testBlockedWords(body)
    })
  }),
  http.post(`${API}/studio/moderation/blocked-words`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      const added = addBlockedWord(body)
      studio.requireStudioRole('moderator', 'circle.blocked_word.added', added.word)
      return added
    }, 201)
  }),
  http.delete(`${API}/studio/moderation/blocked-words/:word`, ({ params }) =>
    respond(async () => {
      const studio = await studioMock()
      studio.requireStudioRole('moderator')
      removeBlockedWord(decodeURIComponent(String(params.word)))
      studio.requireStudioRole('moderator', 'circle.blocked_word.removed', String(params.word))
    }, 204),
  ),

  // ---- Clips (D-043) ----
  http.post(`${API}/clips`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => createClip(body))
  }),
  http.get(`${API}/clips/mine`, () => respond(() => ({ items: myClips() }))),
  http.get(`${API}/clips/:id`, ({ params }) => respond(() => getClip(String(params.id)))),
  http.delete(`${API}/clips/:id`, ({ params }) => respond(() => deleteClip(String(params.id)))),

  // ---- Community (D-044) ----
  http.get(`${API}/groups`, ({ request }) =>
    respond(() => ({
      items: listGroups(new URL(request.url).searchParams.get('scope') ?? 'mine'),
    })),
  ),
  http.post(`${API}/groups`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => createGroup(body))
  }),
  http.get(`${API}/groups/:id`, ({ params }) => respond(() => getGroup(String(params.id)))),
  http.post(`${API}/groups/:id/join`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() =>
      joinGroup(String(params.id), typeof body.token === 'string' ? body.token : null),
    )
  }),
  http.post(`${API}/groups/:id/leave`, ({ params }) =>
    respond(() => leaveGroup(String(params.id))),
  ),
  http.post(`${API}/groups/:id/invite`, ({ params }) =>
    respond(() => regenerateInvite(String(params.id))),
  ),
  http.get(`${API}/groups/:id/members`, ({ params }) =>
    respond(() => ({ items: listMembers(String(params.id)) })),
  ),
  http.put(`${API}/groups/:id/members/:member/role`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => ({
      items: setMemberRole(String(params.id), String(params.member), body.role),
    }))
  }),
  http.delete(`${API}/groups/:id/members/:member`, ({ params }) =>
    respond(() => ({ items: removeGroupMember(String(params.id), String(params.member)) })),
  ),
  http.get(`${API}/groups/:id/posts`, ({ params }) => respond(() => listPosts(String(params.id)))),
  http.post(`${API}/groups/:id/posts`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => {
      const post = createPost(String(params.id), body)
      publish({ type: 'post', channel: `group:${post.group_id}`, post })
      return post
    })
  }),
  http.delete(`${API}/groups/:id/posts/:post`, ({ params }) =>
    respond(() => {
      const gone = deletePost(String(params.id), String(params.post))
      publish({ type: 'post_removed', channel: `group:${params.id}`, post_id: String(params.post) })
      return gone
    }),
  ),
  http.put(`${API}/groups/:id/posts/:post/vote`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => votePoll(String(params.id), String(params.post), body.option))
  }),
  http.put(`${API}/groups/:id/posts/:post/side`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => voteDebate(String(params.id), String(params.post), body.side))
  }),
  http.get(`${API}/groups/:id/posts/:post/replies`, ({ params }) =>
    respond(() => debateReplies(String(params.id), String(params.post))),
  ),
  http.post(`${API}/groups/:id/posts/:post/replies`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => replyDebate(String(params.id), String(params.post), body))
  }),
  http.get(`${API}/groups/:id/watchlist`, ({ params }) =>
    respond(() => groupWatchlist(String(params.id))),
  ),
  http.put(`${API}/groups/:id/watchlist/:title`, ({ params }) =>
    respond(() => setGroupWatchlist(String(params.id), String(params.title), true)),
  ),
  http.delete(`${API}/groups/:id/watchlist/:title`, ({ params }) =>
    respond(() => setGroupWatchlist(String(params.id), String(params.title), false)),
  ),
  http.get(`${API}/me/safety`, () => respond(() => listSafety())),
  http.put(`${API}/people/:id/:kind`, ({ params }) => {
    const kind = String(params.kind)
    if (kind !== 'block' && kind !== 'mute') return notFound()
    return respond(() => setSafety(kind, String(params.id), true))
  }),
  http.delete(`${API}/people/:id/:kind`, ({ params }) => {
    const kind = String(params.kind)
    if (kind !== 'block' && kind !== 'mute') return notFound()
    return respond(() => setSafety(kind, String(params.id), false))
  }),
  http.post(`${API}/reports`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => report(body))
  }),
  http.get(`${API}/titles/:id/my-review`, ({ params }) =>
    respond(() => myReview(String(params.id))),
  ),
  http.put(`${API}/titles/:id/rating`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => setRating(String(params.id), body.rating))
  }),
  http.put(`${API}/titles/:id/review`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(() => saveReview(String(params.id), body))
  }),
  http.delete(`${API}/titles/:id/review`, ({ params }) =>
    respond(() => deleteReview(String(params.id))),
  ),

  // ---- Glow (D-045) ----
  http.post(`${API}/glow`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => glow(body, 'this-device'))
  }),

  // ---- Downloads (D-046) ----
  http.get(`${API}/downloads`, () => respond(() => listDownloads())),
  http.get(`${API}/downloads/options/:title`, ({ params }) =>
    respond(() => downloadOptions(String(params.title))),
  ),
  http.post(`${API}/downloads`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(() => createDownload(body))
  }),
  http.post(`${API}/downloads/:id/renew`, ({ params }) =>
    respond(() => renewDownload(String(params.id))),
  ),
  http.delete(`${API}/downloads/:id`, ({ params }) =>
    respond(() => deleteDownload(String(params.id))),
  ),
  // Studio (spec 8.16, D-047). Staff roles only, checked in the mock.
  http.get(`${API}/studio/me`, () => respond(async () => (await studioMock()).myStudioRoles())),
  http.post(`${API}/studio/preview-role`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).grantPreviewRole(body.role))
  }),
  http.post(`${API}/requests`, async ({ request }) => {
    const body = await jsonBody(request)
    try {
      const out = (await requestsMock()).createRequest(body)
      // A repeat returns the request already made, with 200 (D-092).
      return out.created
        ? HttpResponse.json(out.request, { status: 201 })
        : HttpResponse.json({ ...out.request, already_requested: true }, { status: 200 })
    } catch (err) {
      if (err instanceof MockError)
        return errorResponse(err.status, err.code, err.message, err.details)
      throw err
    }
  }),
  http.get(`${API}/requests`, ({ request }) =>
    respond(async () =>
      (await requestsMock()).myRequests(new URL(request.url).searchParams.get('title_id')),
    ),
  ),
  http.delete(`${API}/requests/:id`, ({ params }) =>
    respond(async () => (await requestsMock()).withdrawRequest(String(params.id))),
  ),
  http.get(`${API}/studio/requests`, ({ request }) =>
    respond(async () => {
      ;(await studioMock()).requireStudioRole('moderator')
      const u = new URL(request.url).searchParams
      return (await requestsMock()).demand({
        days: u.get('days') ?? '28',
        status: u.get('status'),
        q: u.get('q'),
      })
    }),
  ),
  ...(['link', 'decline', 'reopen'] as const).map((action) =>
    http.post(`${API}/studio/requests/${action}`, async ({ request }) => {
      const body = await jsonBody(request)
      return respond(async () => {
        const studio = await studioMock()
        studio.requireStudioRole('editor')
        const m = await requestsMock()
        const out =
          action === 'link'
            ? m.linkDemand(body)
            : action === 'decline'
              ? m.declineDemand(body)
              : m.reopenDemand(body)
        const done = { link: 'linked', decline: 'declined', reopen: 'reopened' }[action]
        studio.requireStudioRole('editor', `requests.${done}`, String(body.key ?? ''))
        return out
      })
    }),
  ),
  // Producer onboarding (D-101 to D-104).
  http.get(`${API}/producer-agreement`, () =>
    respond(async () => (await studioMock()).producerAgreement()),
  ),
  http.get(`${API}/producer-applications/me`, () =>
    respond(async () => (await studioMock()).myApplication()),
  ),
  http.post(`${API}/producer-applications`, async ({ request }) => {
    const body = await jsonBody(request)
    try {
      return HttpResponse.json((await studioMock()).applyProducer(body), { status: 201 })
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.post(`${API}/producer-applications/:id/withdraw`, ({ params }) =>
    respond(async () => (await studioMock()).withdrawApplication(String(params.id))),
  ),
  http.get(`${API}/studio/applications`, ({ request }) =>
    respond(async () =>
      (await studioMock()).applicationQueue(new URL(request.url).searchParams.get('status')),
    ),
  ),
  http.post(`${API}/studio/applications/:id/approve`, ({ params }) =>
    respond(async () => (await studioMock()).approveApplication(String(params.id))),
  ),
  http.post(`${API}/studio/applications/:id/decline`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).declineApplication(String(params.id), body))
  }),
  http.get(`${API}/studio/titles/:id/agreement`, ({ params }) =>
    respond(async () => (await studioMock()).titleAgreement(String(params.id))),
  ),
  http.post(`${API}/studio/titles/:id/agreement`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).acceptAgreement(String(params.id), body))
  }),
  http.put(`${API}/studio/titles/:id/agreement/terms`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).setRevenueTerms(String(params.id), body))
  }),
  http.get(`${API}/studio/titles/:id/episodes/:episode/frames`, ({ params }) =>
    respond(async () =>
      (await studioMock()).stillFrames(String(params.id), String(params.episode)),
    ),
  ),
  http.post(
    `${API}/studio/titles/:id/episodes/:episode/still/upload`,
    async ({ params, request }) => {
      const body = await jsonBody(request)
      return respond(async () =>
        (await studioMock()).startStillUpload(String(params.id), String(params.episode), body),
      )
    },
  ),
  http.post(`${API}/studio/titles/:id/episodes/:episode/still`, async ({ params, request }) => {
    const body = await jsonBody(request)
    try {
      const out = (await studioMock()).setStill(String(params.id), String(params.episode), body)
      return HttpResponse.json(out, { status: 202 })
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.delete(`${API}/studio/titles/:id/episodes/:episode/still`, ({ params }) =>
    respond(async () =>
      (await studioMock()).removeStill(String(params.id), String(params.episode)),
    ),
  ),
  // Stands in for the bucket's presigned PUT of an episode still.
  http.put('*/mock-storage/stills/:episode/:key', async ({ params, request }) => {
    const u = new URL(request.url).searchParams
    try {
      await (
        await studioMock()
      ).receiveStill(
        `stills/${String(params.episode)}/${String(params.key)}`,
        await request.arrayBuffer(),
        { type: u.get('type') ?? '', size: Number(u.get('size')), sha256: u.get('sha256') ?? '' },
        request.headers.get('x-amz-checksum-sha256'),
      )
      return new HttpResponse(null, { status: 200 })
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.get(`${API}/studio/overview`, () => respond(async () => (await studioMock()).overview())),
  http.get(`${API}/studio/dashboard`, ({ request }) =>
    respond(async () =>
      (await studioMock()).dashboard(Number(new URL(request.url).searchParams.get('days') ?? 28)),
    ),
  ),
  http.get(`${API}/studio/titles`, ({ request }) => {
    const u = new URL(request.url)
    return respond(async () =>
      (await studioMock()).listStudioTitles({
        q: u.searchParams.get('q') ?? undefined,
        status: u.searchParams.get('status') ?? undefined,
      }),
    )
  }),
  http.post(`${API}/studio/titles`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).createStudioTitle(body))
  }),
  http.get(`${API}/studio/titles/:id`, ({ params }) =>
    respond(async () => (await studioMock()).getStudioTitle(String(params.id))),
  ),
  http.patch(`${API}/studio/titles/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).updateStudioTitle(String(params.id), body))
  }),
  http.delete(`${API}/studio/titles/:id`, ({ params }) =>
    respond(async () => (await studioMock()).deleteStudioTitle(String(params.id))),
  ),
  http.put(`${API}/studio/titles/:id/rights`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).updateRights(String(params.id), body))
  }),
  http.put(`${API}/studio/titles/:id/episodes/:episode/release`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await studioMock()).releaseEpisode(String(params.id), String(params.episode), body),
    )
  }),
  http.post(`${API}/studio/titles/:id/status`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).setStatus(String(params.id), body))
  }),
  http.get(`${API}/studio/titles/:id/subtitles`, ({ params }) =>
    respond(async () => (await studioMock()).listSubtitles(String(params.id))),
  ),
  http.post(`${API}/studio/titles/:id/subtitles`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(
      async () => (await studioMock()).uploadSubtitleTrack(String(params.id), body),
      201,
    )
  }),
  http.get(`${API}/studio/titles/:id/subtitles/:track`, ({ params }) =>
    respond(async () =>
      (await studioMock()).getSubtitleTrack(String(params.id), String(params.track)),
    ),
  ),
  http.put(`${API}/studio/titles/:id/subtitles/:track`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await studioMock()).saveSubtitleTrack(String(params.id), String(params.track), body),
    )
  }),
  http.delete(`${API}/studio/titles/:id/subtitles/:track`, ({ params }) =>
    respond(async () =>
      (await studioMock()).deleteSubtitleTrack(String(params.id), String(params.track)),
    ),
  ),
  http.post(`${API}/studio/titles/:id/subtitles/:track/approve`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await studioMock()).approveSubtitleTrack(String(params.id), String(params.track), body),
    )
  }),
  http.post(`${API}/studio/titles/:id/subtitles/:track/withdraw`, ({ params }) =>
    respond(async () =>
      (await studioMock()).withdrawSubtitleTrack(String(params.id), String(params.track)),
    ),
  ),
  http.post(`${API}/studio/titles/:id/subtitles/:track/retry`, ({ params }) =>
    respond(async () =>
      (await studioMock()).retrySubtitleTrack(String(params.id), String(params.track)),
    ),
  ),
  http.post(`${API}/studio/uploads`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).createUpload(body))
  }),
  http.get(`${API}/studio/uploads/:id`, ({ params }) =>
    respond(async () => (await studioMock()).getUpload(String(params.id))),
  ),
  http.post(`${API}/studio/uploads/:id/parts`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).partUrls(String(params.id), body))
  }),
  http.delete(`${API}/studio/uploads/:id`, ({ params }) =>
    respond(async () => (await studioMock()).cancelUpload(String(params.id))),
  ),
  http.post(`${API}/studio/uploads/:id/complete`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await studioMock()).completeUpload(
        String(params.id),
        body,
        request.headers.get('Idempotency-Key'),
      ),
    )
  }),
  // Stands in for the storage bucket's presigned part URLs; returns the part's ETag.
  http.put('*/mock-storage/uploads/:id/:part', async ({ params, request }) => {
    try {
      const { etag } = await (
        await studioMock()
      ).receivePart(
        String(params.id),
        Number(params.part),
        await request.arrayBuffer(),
        new URL(request.url).searchParams.get('sha256') ?? '',
        request.headers.get('x-amz-checksum-sha256'),
      )
      return new HttpResponse(null, { status: 200, headers: { ETag: `"${etag}"` } })
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.get(`${API}/studio/jobs`, () => respond(async () => (await studioMock()).listJobs())),
  http.post(`${API}/studio/jobs/:id/retry`, ({ params }) =>
    respond(async () => (await studioMock()).retryJob(String(params.id))),
  ),
  http.get(`${API}/studio/licences/expiring`, ({ request }) => {
    const days = Number(new URL(request.url).searchParams.get('days') ?? 30)
    return respond(async () =>
      (await studioMock()).expiringLicences(Number.isFinite(days) && days >= 1 ? days : 30),
    )
  }),
  http.get(`${API}/studio/collections`, () =>
    respond(async () => (await studioMock()).listCollections()),
  ),
  http.patch(`${API}/studio/collections/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).saveCollection(String(params.id), body))
  }),
  http.post(`${API}/studio/collections/:id/move`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await studioMock()).moveCollection(String(params.id), body.direction),
    )
  }),
  http.get(`${API}/studio/users`, () =>
    respond(async () => (await studioMock()).listStudioUsers()),
  ),
  http.put(`${API}/studio/users/:id/roles`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).setUserRoles(String(params.id), body))
  }),
  http.get(`${API}/studio/moderation`, () =>
    respond(async () => (await studioMock()).moderationQueue()),
  ),
  http.post(`${API}/studio/moderation/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await studioMock()).moderate(String(params.id), body.action))
  }),
  http.get(`${API}/studio/audit`, () => respond(async () => (await studioMock()).auditLog())),

  // ---- Monetisation (P2, D-107 to D-113) ------------------------------------------------------
  http.get(`${API}/billing/offers`, () => respond(async () => (await billingMock()).offers())),
  http.post(`${API}/billing/checkout`, async ({ request }) => {
    const body = await jsonBody(request)
    const key = request.headers.get('idempotency-key')
    return respond(async () => (await billingMock()).checkout(body, key), 201)
  }),
  http.post(`${API}/billing/verify`, async ({ request }) => {
    const body = await jsonBody(request)
    const outcome = body.outcome === 'success' || body.outcome === 'failed' ? body.outcome : null
    return respond(async () =>
      (await billingMock()).verify(
        String(body.reference ?? ''),
        outcome,
        typeof body.channel === 'string' ? body.channel : 'card',
      ),
    )
  }),
  http.get(`${API}/billing/me`, () => respond(async () => (await billingMock()).me())),
  http.post(`${API}/billing/subscription/cancel`, () =>
    respond(async () => (await billingMock()).cancel()),
  ),
  http.get(`${API}/premieres/:key/access`, ({ params, request }) =>
    respond(async () =>
      (await billingMock()).premiereAccess(
        String(params.key),
        new URL(request.url).searchParams.get('party'),
      ),
    ),
  ),
  http.get(`${API}/ads/banner`, async () => {
    const ad = (await billingMock()).banner()
    return HttpResponse.json(ad)
  }),
  http.post(`${API}/ads/events`, async ({ request }) => {
    const body = await jsonBody(request)
    const event = String(body.event)
    if (['impression', 'click', 'skip', 'complete'].includes(event)) {
      ;(await billingMock()).adEvent(String(body.token ?? ''), event as AdEvent)
    }
    return new HttpResponse(null, { status: 204 })
  }),
  http.get(`${API}/studio/payments`, ({ request }) => {
    const u = new URL(request.url).searchParams
    return respond(async () =>
      (await billingMock()).studioPayments({
        status: u.get('status') ?? undefined,
        purpose: u.get('purpose') ?? undefined,
        q: u.get('q') ?? undefined,
      }),
    )
  }),
  http.post(`${API}/studio/payments/:id/refund`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).refund(String(params.id), body), 201)
  }),
  http.get(`${API}/studio/titles/:id/premiere`, async ({ params }) => {
    try {
      return HttpResponse.json((await billingMock()).studioPremiere(String(params.id)))
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.put(`${API}/studio/titles/:id/premiere`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).setPremiere(String(params.id), body))
  }),
  http.delete(`${API}/studio/titles/:id/premiere`, ({ params }) =>
    respond(async () => (await billingMock()).removePremiere(String(params.id))),
  ),
  http.get(`${API}/studio/ads`, () => respond(async () => (await billingMock()).studioAds())),
  http.post(`${API}/studio/ads`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).createAd(body), 201)
  }),
  http.patch(`${API}/studio/ads/:id`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).updateAd(String(params.id), body))
  }),
  http.delete(`${API}/studio/ads/:id`, ({ params }) =>
    respond(async () => (await billingMock()).deleteAd(String(params.id))),
  ),
  http.get(`${API}/studio/ads/:id/stats`, ({ params, request }) =>
    respond(async () =>
      (await billingMock()).adStats(
        String(params.id),
        Number(new URL(request.url).searchParams.get('days') ?? 30),
      ),
    ),
  ),
  http.post(`${API}/studio/ads/:id/image/upload`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).startAdUpload(String(params.id), body))
  }),
  http.post(`${API}/studio/ads/:id/image`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await billingMock()).setAdImage(String(params.id), body), 202)
  }),
  // Stands in for the bucket's presigned PUT of an ad picture.
  http.put('*/mock-storage/ads/:id/:key', () => new HttpResponse(null, { status: 200 })),

  // Producer trust (P4, D-122 to D-127).
  http.post(`${API}/piracy-reports`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).report(body), 202)
  }),
  http.post(`${API}/studio/protection/trace`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).trace(body))
  }),
  http.get(`${API}/studio/protection/accounts/:id`, ({ params }) =>
    respond(async () => (await protectionMock()).accountState(String(params.id))),
  ),
  http.post(`${API}/studio/protection/accounts/:id/restrict`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).restrict(String(params.id), body))
  }),
  http.post(`${API}/studio/protection/accounts/:id/lift`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).lift(String(params.id), body))
  }),
  // Food ordering with Chowdeck (P5, D-129 to D-133).
  http.get(`${API}/food/link`, () => respond(async () => (await foodMock()).linkStatus())),
  http.post(`${API}/food/link`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await foodMock()).startLink(body))
  }),
  http.delete(`${API}/food/link`, () => respond(async () => (await foodMock()).unlink(), 204)),
  http.post(`${API}/food/_preview/consent`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await foodMock()).consent(body))
  }),
  http.get(`${API}/food/tools`, () => respond(async () => (await foodMock()).tools())),
  http.post(`${API}/food/tools/:name`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await foodMock()).callTool(String(params.name), body))
  }),
  http.post(`${API}/food/quotes`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await foodMock()).quote(body))
  }),
  http.post(`${API}/food/quotes/:id/place`, ({ params, request }) =>
    respond(async () =>
      (await foodMock()).place(String(params.id), request.headers.get('Idempotency-Key')),
    ),
  ),
  http.get(`${API}/food/orders`, () => respond(async () => (await foodMock()).orders())),
  http.get(`${API}/food/orders/:id`, ({ params }) =>
    respond(async () => (await foodMock()).order(String(params.id))),
  ),
  http.get(`${API}/appeals/:token`, ({ params }) =>
    respond(async () => (await protectionMock()).appeal(String(params.token))),
  ),
  http.post(`${API}/appeals/:token`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).sendAppeal(String(params.token), body))
  }),
  http.get(`${API}/studio/protection/appeals`, ({ request }) =>
    respond(async () => (await protectionMock()).appeals(new URL(request.url))),
  ),
  http.post(`${API}/studio/protection/appeals/:id/decide`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).decideAppeal(String(params.id), body))
  }),
  http.get(`${API}/studio/titles/:id/protection`, ({ params }) =>
    respond(async () => (await protectionMock()).titleProtection(String(params.id))),
  ),
  http.put(`${API}/studio/titles/:id/protection`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).setTitleProtection(String(params.id), body))
  }),
  http.get(`${API}/studio/takedowns`, ({ request }) =>
    respond(async () => (await protectionMock()).takedowns(new URL(request.url))),
  ),
  http.post(`${API}/studio/takedowns`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).requestTakedown(body), 201)
  }),
  http.get(`${API}/studio/takedowns/:id`, ({ params }) =>
    respond(async () => (await protectionMock()).takedown(String(params.id))),
  ),
  http.post(`${API}/studio/takedowns/:id/status`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).setStatus(String(params.id), body))
  }),
  http.post(`${API}/studio/takedowns/:id/notes`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await protectionMock()).addNote(String(params.id), body))
  }),
  http.get(`${API}/studio/takedowns/:id/notice`, ({ params }) =>
    respond(async () => (await protectionMock()).notice(String(params.id))),
  ),
  http.post(`${API}/studio/takedowns/:id/notice-copied`, ({ params }) =>
    respond(async () => (await protectionMock()).noticeCopied(String(params.id)), 204),
  ),
  http.get(`${API}/studio/monitor`, () =>
    respond(async () => (await protectionMock()).monitorStatus()),
  ),
  http.get(`${API}/studio/monitor/hits`, ({ request }) =>
    respond(async () => (await protectionMock()).hits(new URL(request.url))),
  ),
  http.post(`${API}/studio/monitor/hits/:id/dismiss`, ({ params }) =>
    respond(async () => (await protectionMock()).reviewHit(String(params.id), 'dismiss')),
  ),
  http.post(`${API}/studio/monitor/hits/:id/open-case`, ({ params }) =>
    respond(async () => (await protectionMock()).reviewHit(String(params.id), 'open_case')),
  ),
  http.post(`${API}/studio/monitor/run`, () =>
    respond(async () => (await protectionMock()).runMonitor()),
  ),

  // Producer payouts (P3, D-114 to D-121).
  http.get(`${API}/studio/payouts/me`, () =>
    respond(async () => (await payoutsMock()).payoutsMe()),
  ),
  http.get(`${API}/studio/payouts/banks`, () => respond(async () => (await payoutsMock()).banks())),
  http.post(`${API}/studio/payouts/account/resolve`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).resolveAccount(body))
  }),
  http.post(`${API}/studio/payouts/account/confirm`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).confirmAccount(body), 201)
  }),
  http.delete(`${API}/studio/payouts/account/pending`, () =>
    respond(async () => (await payoutsMock()).cancelChange()),
  ),
  http.get(`${API}/studio/payouts/statements/:file`, async ({ params }) => {
    const [id, ext] = String(params.file).split('.')
    try {
      const m = await payoutsMock()
      if (ext === 'csv') return m.statementCsv(id ?? '')
      if (ext === 'pdf') return m.statementPdf(id ?? '')
      return errorResponse(404, 'PAYOUT_STATEMENT_NOT_FOUND', 'No such statement.')
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.get(`${API}/studio/payouts/runs`, () =>
    respond(async () => (await payoutsMock()).listRuns()),
  ),
  http.post(`${API}/studio/payouts/runs`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).prepareRun(body), 201)
  }),
  http.get(`${API}/studio/payouts/runs/:id`, ({ params }) =>
    respond(async () => (await payoutsMock()).getRun(String(params.id))),
  ),
  http.post(`${API}/studio/payouts/runs/:id/approve`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).approve(String(params.id), body))
  }),
  http.delete(`${API}/studio/payouts/runs/:id`, ({ params }) =>
    respond(async () => (await payoutsMock()).discard(String(params.id))),
  ),
  http.get(`${API}/studio/payouts/export.csv`, async () => {
    try {
      return (await payoutsMock()).exportCsv()
    } catch (err) {
      if (err instanceof MockError) return errorResponse(err.status, err.code, err.message)
      throw err
    }
  }),
  http.get(`${API}/studio/payouts/ad-revenue`, () =>
    respond(async () => (await payoutsMock()).listAdRevenue()),
  ),
  http.post(`${API}/studio/payouts/ad-revenue`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).addAdRevenue(body), 201)
  }),
  http.delete(`${API}/studio/payouts/ad-revenue/:id`, ({ params }) =>
    respond(async () => (await payoutsMock()).removeAdRevenue(String(params.id))),
  ),
  http.get(`${API}/studio/payouts/flags`, ({ request }) =>
    respond(async () =>
      (await payoutsMock()).listFlags(new URL(request.url).searchParams.get('month')),
    ),
  ),
  http.post(`${API}/studio/payouts/flags`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).addFlag(body), 201)
  }),
  http.post(`${API}/studio/payouts/flags/:session/:reason/clear`, async ({ params, request }) => {
    const body = await jsonBody(request)
    return respond(async () =>
      (await payoutsMock()).clearFlag(String(params.session), String(params.reason), body),
    )
  }),
  http.get(`${API}/studio/payouts/blocklist`, () =>
    respond(async () => (await payoutsMock()).listBlocks()),
  ),
  http.post(`${API}/studio/payouts/blocklist`, async ({ request }) => {
    const body = await jsonBody(request)
    return respond(async () => (await payoutsMock()).addBlock(body), 201)
  }),
  http.delete(`${API}/studio/payouts/blocklist/:id`, ({ params }) =>
    respond(async () => (await payoutsMock()).removeBlock(String(params.id))),
  ),
]
