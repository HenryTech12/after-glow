// Mock Movie Circles (spec 8.8). Every title has a public circle whose seeded comments are
// spread across the preview stream. The rules the API keeps in Increment 9:
// - only comments up to the viewer's position are returned (the spoiler-safe window), with a
//   count of what stays hidden;
// - "After the credits" and "Show all" open once the viewer has finished (their word, or 90%);
// - kids profiles have circles off until the account owner turns them on;
// - reports hold a comment for review once REPORT_HOLD people report it; moderators hide,
//   restore or dismiss it and can pause an author's posting;
// - a viewer never sees comments by people they blocked;
// - posting needs an account, is rate-limited and filtered; a Private comment is a note only its
//   author sees, Anonymous drops the name, Public shows the profile name.
import type {
  BlockedPerson,
  CircleComment,
  CircleMode,
  CircleReportReason,
  CircleThread,
  CircleWindow,
} from '../../lib/api/types.ts'
import { rngFor } from '../../lib/art/random.ts'
import { registerAccountData, settingsOf, viewer } from './accounts.ts'
import { findSummary } from './catalogue.ts'
import { MockError } from './errors.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'
import {
  PEOPLE,
  partyMessageAuthor,
  registerMessageFilter,
  registerPostingPause,
} from './social.ts'

const STORAGE_KEY = 'afterglow:mock-circles:v2'
const REPORT_HOLD = 3
const REASONS: CircleReportReason[] = ['spoiler', 'abuse', 'spam', 'other']
const WINDOW_SEC = 300
const MAX_TEXT = 400
const POST_EVERY_MS = 5000
const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const
/** Words the mock always refuses (the API's built-in list stands behind it in live mode).
 *  The API's starter list of Pidgin and Yorùbá insults is not copied here: it stays out of the
 *  browser bundle (D-077). Moderators add more in Studio (`blocked_words`). */
const BLOCKED = ['kill yourself', 'idiot']

interface Stored {
  comments: (CircleComment & { author_user: string | null; liked_by: string[] })[]
  reactions: Record<string, Record<string, number>>
  last_post: Record<string, number>
  /** Who liked each seeded comment (their base count comes from the seed). */
  seed_likes: Record<string, string[]>
  /** Reports per comment: reporter, reason, note; cleared once a moderator acts. */
  reports: Record<string, { by: string; reason: CircleReportReason; note: string }[]>
  /** Comment status set by reports or moderators (absent: visible). */
  status: Record<string, 'held' | 'hidden'>
  /** Blocks: blocker → [author key, label, when]. */
  blocks: Record<string, { key: string; name: string; at: string }[]>
  /** Paused authors: user id → until (ISO) and reason. */
  bans: Record<string, { until: string; reason: string; name: string }>
  /** Words and phrases moderators added in Studio (normalised). */
  blocked_words: { word: string; language: string; added_by: string; created_at: string }[]
}

const empty = (): Stored => ({
  comments: [],
  reactions: {},
  last_post: {},
  seed_likes: {},
  reports: {},
  status: {},
  blocks: {},
  bans: {},
  blocked_words: [],
})
let memory: Stored | null = null

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
function load(): Stored {
  const s = storage()
  if (!s) return (memory ??= empty())
  try {
    const raw = s.getItem(STORAGE_KEY)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Stored>) } : empty()
  } catch {
    return empty()
  }
}
function save(db: Stored) {
  const s = storage()
  if (!s) {
    memory = db
    return
  }
  s.setItem(STORAGE_KEY, JSON.stringify(db))
}

export function resetCircles() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

const SCENE_LINES = [
  'That opening shot is gorgeous',
  'The music here gives me chills',
  'Okay I was not ready for this',
  'Everyone in my house just gasped',
  'This actor is carrying the whole scene',
  'The colours in this part!',
  'I love how quiet this moment is',
  'Hahaha I’m crying',
  'Rewound this twice already',
  'The tension right now…',
  'Best line so far',
  'Watching with my mum, she is shouting at the screen',
]
const SPOILER_LINES = [
  'I knew who it was from the first scene',
  'Wait until you see what happens next',
]
const AFTER_LINES = [
  'That ending stayed with me all night',
  'Who else wants a sequel?',
  'The final song was perfect',
  'Ten out of ten, watching it again with friends',
]

/** Seed comments are derived from the title, so every visit sees the same circle. */
function seeded(titleId: string): CircleComment[] {
  const rng = rngFor('circle', titleId)
  const out: CircleComment[] = []
  const duration = SAMPLE_MEDIA.duration_sec
  const count = 18 + Math.floor(rng() * 10)
  for (let i = 0; i < count; i++) {
    const person = PEOPLE[Math.floor(rng() * PEOPLE.length)] ?? PEOPLE[0]!
    const anonymous = rng() < 0.2
    const spoiler = rng() < 0.12
    const lines = spoiler ? SPOILER_LINES : SCENE_LINES
    out.push({
      id: `cc_${titleId}_${i}`,
      title_id: titleId,
      episode_id: null,
      thread: 'scene',
      movie_time_sec: Math.round(rng() * (duration - 4) * 10) / 10 + 1,
      author: anonymous ? null : { id: person.id, name: person.name, avatar: person.avatar },
      visibility: anonymous ? 'anonymous' : 'public',
      mine: false,
      text: lines[Math.floor(rng() * lines.length)] ?? '',
      spoiler,
      likes: Math.floor(rng() ** 2 * 60),
      liked: false,
      top: false,
      created_at: new Date(
        Date.UTC(2026, 11, 1) + Math.floor(rng() * 20 * 86_400_000),
      ).toISOString(),
    })
  }
  for (let i = 0; i < 4; i++) {
    const person = PEOPLE[(i * 3) % PEOPLE.length] ?? PEOPLE[0]!
    out.push({
      id: `cc_${titleId}_after_${i}`,
      title_id: titleId,
      episode_id: null,
      thread: 'after_credits',
      movie_time_sec: duration,
      author: { id: person.id, name: person.name, avatar: person.avatar },
      visibility: 'public',
      mine: false,
      text: AFTER_LINES[i] ?? '',
      spoiler: false,
      likes: Math.floor(rng() * 30),
      liked: false,
      top: false,
      created_at: new Date(Date.UTC(2026, 11, 10 + i)).toISOString(),
    })
  }
  return out
}

/** Who wrote a comment, for blocks: the account for stored ones, the seed person otherwise. */
function authorKey(c: CircleComment & { author_user?: string | null }): string {
  return c.author_user ?? `seed:${c.author?.id ?? c.id}`
}

function findComment(db: Stored, commentId: string) {
  const stored = db.comments.find((c) => c.id === commentId)
  if (stored) return stored
  const titleId = /^cc_(.+?)_(?:after_)?\d+$/.exec(commentId)?.[1]
  return titleId ? seeded(titleId).find((c) => c.id === commentId) : undefined
}

function circlesOn() {
  const profile = viewer()?.profile
  if (profile && profile.circles === false) {
    throw new MockError(
      403,
      'CIRCLES_OFF',
      'Movie Circles are off for this profile. The account owner can turn them on in Profiles.',
    )
  }
}

function writer() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to join the conversation.')
  return v
}

function requireTitle(titleId: string) {
  const t = findSummary(titleId)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  return t
}

/** Viewers "here now": steady per title, changing slowly over the day. */
export function viewersNow(titleId: string, at: number = Date.now()): number {
  const t = findSummary(titleId)
  const base = Math.round((t?.rating_count ?? 1000) / 40)
  const wave = Math.sin(at / 600_000 + rngFor('viewers', titleId)() * 6)
  return Math.max(3, Math.round(base * (0.8 + 0.2 * wave)))
}

export function circleWindow(
  titleId: string,
  q: {
    to: number
    from?: number
    thread?: string
    episode_id?: string | null
    all?: boolean
    finished?: boolean
  },
): CircleWindow {
  const title = requireTitle(titleId)
  circlesOn()
  const thread: CircleThread = q.thread === 'after_credits' ? 'after_credits' : 'scene'
  if (!Number.isFinite(q.to) || q.to < 0) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Send the position you have reached.')
  }
  const finished = q.finished === true
  if ((thread === 'after_credits' || q.all) && !finished) {
    throw new MockError(
      403,
      'CIRCLE_LOCKED',
      q.all
        ? 'This opens once you have finished the film.'
        : 'After the credits opens when you finish the film.',
    )
  }
  const me = viewer()?.user.id ?? null
  const db = load()
  const blocked = new Set((me ? (db.blocks[me] ?? []) : []).map((b) => b.key))
  const episode = q.episode_id ?? null
  const all = [...seeded(title.id), ...db.comments.filter((c) => c.title_id === title.id)]
    .filter(
      (c) =>
        c.thread === thread &&
        (c.episode_id ?? null) === (thread === 'scene' ? episode : c.episode_id),
    )
    // Private comments are notes: only their author gets them. Held comments wait for a
    // moderator (their author still sees them); hidden ones are gone for everyone.
    .filter((c) => {
      const own = db.comments.some((x) => x.id === c.id && x.author_user === me)
      const status = db.status[c.id]
      if (status === 'hidden' || (status === 'held' && !own)) return false
      if (blocked.has(authorKey(c))) return false
      return c.visibility !== 'private' || own
    })
    .map((c) => {
      const stored = db.comments.find((x) => x.id === c.id)
      const likedBy = stored ? stored.liked_by : (db.seed_likes[c.id] ?? [])
      return {
        ...c,
        likes: stored ? likedBy.length : c.likes + likedBy.length,
        liked: me ? likedBy.includes(me) : false,
        mine: !!stored && me !== null && stored.author_user === me,
      }
    })
  const from = Math.max(0, q.from ?? Math.max(0, q.to - WINDOW_SEC))
  const visible =
    thread === 'after_credits' || q.all
      ? all
      : all.filter((c) => c.movie_time_sec >= from && c.movie_time_sec <= q.to)
  // Top comments: the most-liked in each busy 10-second scene.
  const byScene = new Map<number, CircleComment[]>()
  for (const c of visible) {
    const k = Math.floor(c.movie_time_sec / 10)
    byScene.set(k, [...(byScene.get(k) ?? []), c])
  }
  const tops = new Set<string>()
  for (const list of byScene.values()) {
    if (list.length < 3) continue
    const best = [...list].sort((a, b) => b.likes - a.likes)[0]
    if (best) tops.add(best.id)
  }
  const items = visible
    .map((c) => {
      const {
        author_user: _a,
        liked_by: _l,
        ...pub
      } = c as CircleComment & { author_user?: string; liked_by?: string[] }
      void _a
      void _l
      return { ...pub, top: tops.has(c.id) }
    })
    .sort((a, b) => a.movie_time_sec - b.movie_time_sec)
  const counts = db.reactions[title.id] ?? {}
  return {
    items,
    hidden_after:
      thread === 'after_credits' || q.all ? 0 : all.filter((c) => c.movie_time_sec > q.to).length,
    viewers: viewersNow(title.id),
    reactions: REACTIONS.map((emoji) => ({ emoji, count: counts[emoji] ?? 0 })),
    finished,
    last_event_id: '0-0',
  }
}

export function postComment(titleId: string, body: Record<string, unknown>): CircleComment {
  const title = requireTitle(titleId)
  const v = writer()
  circlesOn()
  const ban = load().bans[v.user.id]
  if (ban && Date.parse(ban.until) > Date.now()) {
    throw new MockError(
      403,
      'CIRCLE_BANNED',
      'A moderator has paused your posting in Movie Circles.',
    )
  }
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > MAX_TEXT) {
    throw new MockError(422, 'VALIDATION_ERROR', `Write up to ${MAX_TEXT} characters.`)
  }
  if (
    wordMatches(
      text,
      load().blocked_words.map((w) => w.word),
    ).length > 0
  ) {
    throw new MockError(422, 'COMMENT_FILTERED', 'That comment breaks the community rules.')
  }
  const at = Number(body.movie_time_sec)
  if (!Number.isFinite(at) || at < 0 || at > title.runtime_min * 60 + 60) {
    throw new MockError(422, 'VALIDATION_ERROR', 'The comment needs a moment in the film.')
  }
  const thread: CircleThread = body.thread === 'after_credits' ? 'after_credits' : 'scene'
  const mode: CircleMode = settingsOf(v.user.id).privacy.circle_mode
  const db = load()
  const now = Date.now()
  if (now - (db.last_post[v.user.id] ?? 0) < POST_EVERY_MS) {
    throw new MockError(429, 'SLOW_MODE', 'Slow mode is on: one comment every few seconds.')
  }
  db.last_post[v.user.id] = now
  const name = v.profile?.name ?? v.user.display_name
  const comment = {
    id: `cc_${crypto.randomUUID().slice(0, 12)}`,
    title_id: title.id,
    episode_id: typeof body.episode_id === 'string' ? body.episode_id : null,
    thread,
    movie_time_sec:
      thread === 'after_credits' ? SAMPLE_MEDIA.duration_sec : Math.round(at * 10) / 10,
    author:
      mode === 'anonymous' ? null : { id: v.user.id, name, avatar: v.profile?.avatar ?? 'ember' },
    visibility: mode,
    mine: true,
    text,
    spoiler: body.spoiler === true,
    likes: 0,
    liked: false,
    top: false,
    created_at: new Date(now).toISOString(),
    author_user: v.user.id,
    liked_by: [] as string[],
  }
  db.comments.push(comment)
  save(db)
  const { author_user: _a, liked_by: _l, ...pub } = comment
  void _a
  void _l
  return pub
}

export function likeComment(commentId: string, on: boolean): { likes: number; liked: boolean } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to like comments.')
  const db = load()
  const stored = db.comments.find((c) => c.id === commentId)
  const titleId = /^cc_(.+?)_(?:after_)?\d+$/.exec(commentId)?.[1]
  const seed = !stored && titleId ? seeded(titleId).find((c) => c.id === commentId) : undefined
  if (!stored && !seed) throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  const list = stored ? stored.liked_by : (db.seed_likes[commentId] ??= [])
  const i = list.indexOf(v.user.id)
  if (on && i < 0) list.push(v.user.id)
  if (!on && i >= 0) list.splice(i, 1)
  save(db)
  return { likes: (stored ? 0 : (seed?.likes ?? 0)) + list.length, liked: on }
}

export function reportComment(commentId: string, body: Record<string, unknown>): void {
  const v = writer()
  const db = load()
  const c = findComment(db, commentId)
  if (!c || db.status[commentId] === 'hidden') {
    throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  }
  if ('author_user' in c && c.author_user === v.user.id) {
    throw new MockError(422, 'VALIDATION_ERROR', 'You can delete your own comment instead.')
  }
  const reason = body.reason as CircleReportReason
  if (!REASONS.includes(reason)) throw new MockError(422, 'VALIDATION_ERROR', 'Pick a reason.')
  const list = (db.reports[commentId] ??= [])
  if (list.some((r) => r.by === v.user.id)) return
  list.push({
    by: v.user.id,
    reason,
    note: typeof body.note === 'string' ? body.note.slice(0, 200) : '',
  })
  if (list.length >= REPORT_HOLD && !db.status[commentId]) db.status[commentId] = 'held'
  save(db)
}

export function blockAuthor(commentId: string): BlockedPerson {
  const v = writer()
  const db = load()
  const c = findComment(db, commentId)
  if (!c) throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  const key = authorKey(c)
  if (key === v.user.id) throw new MockError(422, 'VALIDATION_ERROR', 'You can’t block yourself.')
  const list = (db.blocks[v.user.id] ??= [])
  let found = list.find((b) => b.key === key)
  if (!found) {
    found = {
      key,
      name: c.visibility === 'anonymous' ? 'Anonymous viewer' : (c.author?.name ?? 'Someone'),
      at: new Date().toISOString(),
    }
    list.push(found)
    save(db)
  }
  return { id: `b_${list.indexOf(found)}_${key.length}`, name: found.name, blocked_at: found.at }
}

export function listBlocks(): { items: BlockedPerson[] } {
  const v = writer()
  const list = load().blocks[v.user.id] ?? []
  return {
    items: list.map((b, i) => ({ id: `b_${i}_${b.key.length}`, name: b.name, blocked_at: b.at })),
  }
}

export function unblock(blockId: string): void {
  const v = writer()
  const db = load()
  const list = db.blocks[v.user.id] ?? []
  const i = list.findIndex((b, n) => `b_${n}_${b.key.length}` === blockId)
  if (i < 0) throw new MockError(404, 'BLOCK_NOT_FOUND', 'That person is not blocked.')
  list.splice(i, 1)
  save(db)
}

// ---- Studio moderation --------------------------------------------------------------------------

export type ModerationState = 'open' | 'held' | 'hidden'

function queueItem(db: Stored, c: CircleComment & { author_user?: string | null }) {
  const reports = db.reports[c.id] ?? []
  const byReason = new Map<string, number>()
  for (const r of reports) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1)
  return {
    id: c.id,
    title_id: c.title_id,
    title_name: findSummary(c.title_id)?.title ?? c.title_id,
    thread: c.thread,
    movie_time_sec: c.movie_time_sec,
    text: c.text,
    spoiler: c.spoiler,
    visibility: c.visibility,
    status: db.status[c.id] ?? 'visible',
    author_name: c.author?.name ?? 'Anonymous viewer',
    author_ref: authorKey(c),
    reports: [...byReason].map(([reason, count]) => ({ reason, count })),
    notes: reports
      .map((r) => r.note)
      .filter(Boolean)
      .slice(0, 5),
    created_at: c.created_at,
  }
}

export function moderationQueue(state: ModerationState) {
  const db = load()
  const ids =
    state === 'open'
      ? Object.keys(db.reports).filter(
          (id) => (db.reports[id]?.length ?? 0) > 0 && db.status[id] !== 'hidden',
        )
      : Object.keys(db.status).filter((id) => db.status[id] === state)
  return {
    items: ids
      .map((id) => findComment(db, id))
      .filter((c): c is NonNullable<typeof c> => !!c)
      .map((c) => queueItem(db, c))
      .sort((a, b) => b.reports.length - a.reports.length),
  }
}

export function moderate(commentId: string, body: Record<string, unknown>) {
  const db = load()
  const c = findComment(db, commentId)
  if (!c) throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  const action = body.action
  if (action !== 'hide' && action !== 'restore' && action !== 'dismiss') {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose hide, restore or dismiss.')
  }
  if (action === 'hide') db.status[commentId] = 'hidden'
  else delete db.status[commentId]
  delete db.reports[commentId]
  save(db)
  return queueItem(db, c)
}

export function listBans() {
  const db = load()
  const now = Date.now()
  return {
    items: Object.entries(db.bans)
      .filter(([, b]) => Date.parse(b.until) > now)
      .map(([user, b]) => ({ id: `bn_${user}`, name: b.name, until: b.until, reason: b.reason })),
  }
}

export function banAuthor(body: Record<string, unknown>) {
  const db = load()
  const id = typeof body.comment_id === 'string' ? body.comment_id : ''
  const c = id ? findComment(db, id) : undefined
  // One pause for circles and party chat: a reported party message names its author too.
  const fromParty = c ? null : partyMessageAuthor(id)
  if (!c && !fromParty) throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  const days = Number(body.days)
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!Number.isInteger(days) || days < 1 || days > 365 || !reason) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Give 1 to 365 days and a reason.')
  }
  const user = c ? authorKey(c) : fromParty!.key
  const until = new Date(Date.now() + days * 86_400_000).toISOString()
  db.bans[user] = {
    until,
    reason,
    name: c ? (c.author?.name ?? 'Anonymous viewer') : fromParty!.name,
  }
  save(db)
  return { id: `bn_${user}`, name: db.bans[user]!.name, until, reason }
}

export function liftBan(banId: string): void {
  const db = load()
  const user = banId.replace(/^bn_/, '')
  if (!db.bans[user]) throw new MockError(404, 'BAN_NOT_FOUND', 'That ban was not found.')
  delete db.bans[user]
  save(db)
}

export function deleteComment(commentId: string): string {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in first.')
  const db = load()
  const c = db.comments.find((x) => x.id === commentId)
  if (!c || c.author_user !== v.user.id) {
    throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  }
  db.comments = db.comments.filter((x) => x.id !== commentId)
  save(db)
  return c.title_id
}

/** Reactions arrive batched: counts per emoji since the last send. */
export function addReactions(titleId: string, body: Record<string, unknown>): void {
  const title = requireTitle(titleId)
  if (!viewer()) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to react.')
  circlesOn()
  const counts = body.counts
  if (!counts || typeof counts !== 'object') {
    throw new MockError(422, 'VALIDATION_ERROR', 'Send reaction counts.')
  }
  const db = load()
  const target = (db.reactions[title.id] ??= {})
  for (const [emoji, n] of Object.entries(counts as Record<string, unknown>)) {
    if (!REACTIONS.includes(emoji as (typeof REACTIONS)[number])) continue
    const k = Math.min(20, Math.max(0, Math.floor(Number(n) || 0)))
    target[emoji] = (target[emoji] ?? 0) + k
  }
  save(db)
}

registerAccountData({
  exportFor: (userId) => ({
    circle_comments: load()
      .comments.filter((c) => c.author_user === userId)
      .map((c) => ({
        title_id: c.title_id,
        movie_time_sec: c.movie_time_sec,
        text: c.text,
        visibility: c.visibility,
        at: c.created_at,
      })),
  }),
  remove: (userId) => {
    const db = load()
    db.comments = db.comments.filter((c) => c.author_user !== userId)
    save(db)
  },
})

// ---- Blocked words (D-077) ----------------------------------------------------------------------

/** Lower case, accents and look-alike digits folded, runs of a letter collapsed, everything
 *  else a single space: the API's normalised form, closely enough for the mock. */
export function normaliseWord(text: string): string {
  const folded = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(
      /[013457@]/g,
      (c) => ({ '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a' })[c] ?? c,
    )
  return folded
    .replace(/[^a-z]+/g, ' ')
    .replace(/([a-z])\1+/g, '$1')
    .trim()
}

function wordMatches(text: string, extra: string[]): string[] {
  const words = normaliseWord(text).split(' ')
  // Runs of three or more single letters joined up, as the API does ("k p a k o").
  const joined: string[] = []
  let run: string[] = []
  for (const w of [...words, '']) {
    if (w.length === 1) {
      run.push(w)
      continue
    }
    if (run.length >= 3) joined.push(run.join(''))
    run = []
  }
  const flat = ` ${[...words, ...joined].join(' ')} `
  return [...BLOCKED.map(normaliseWord), ...extra].filter((w) => flat.includes(` ${w} `)).sort()
}

export function listBlockedWords() {
  const db = load()
  const fixed = BLOCKED.map((word) => ({
    word,
    kind: word.includes(' ') ? ('phrase' as const) : ('word' as const),
    language: '',
    source: 'built_in' as const,
    added_by: null,
    created_at: null,
  }))
  const added = db.blocked_words.map((w) => ({
    word: w.word,
    kind: w.word.includes(' ') ? ('phrase' as const) : ('word' as const),
    language: w.language,
    source: 'studio' as const,
    added_by: w.added_by,
    created_at: w.created_at,
  }))
  return { items: [...fixed, ...added.sort((a, b) => a.word.localeCompare(b.word))] }
}

function cleanWord(raw: unknown): string {
  const word = normaliseWord(typeof raw === 'string' ? raw : '')
  if (word.replace(/ /g, '').length < 2) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Enter a word of at least two letters.')
  }
  if (word.length > 60) throw new MockError(422, 'VALIDATION_ERROR', 'Keep it to 60 letters.')
  return word
}

export function addBlockedWord(body: Record<string, unknown>) {
  const addedBy = viewer()?.user.display_name ?? 'Moderator'
  const db = load()
  const word = cleanWord(body.word)
  const language = typeof body.language === 'string' ? body.language : ''
  if (!/^([a-z]{2,3})?$/.test(language)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose a language code, or none.')
  }
  if (listBlockedWords().items.some((w) => w.word === word)) {
    throw new MockError(409, 'BLOCKED_WORD_EXISTS', `“${word}” is already on the list.`)
  }
  const row = { word, language, added_by: addedBy, created_at: new Date().toISOString() }
  db.blocked_words.push(row)
  save(db)
  return {
    ...row,
    kind: word.includes(' ') ? ('phrase' as const) : ('word' as const),
    source: 'studio' as const,
  }
}

export function removeBlockedWord(raw: string): void {
  const db = load()
  const word = normaliseWord(raw)
  if (BLOCKED.map(normaliseWord).includes(word)) {
    throw new MockError(
      409,
      'BLOCKED_WORD_FIXED',
      'This word is built in or set in the server’s configuration: it can’t be removed in Studio.',
    )
  }
  if (!db.blocked_words.some((w) => w.word === word)) {
    throw new MockError(404, 'BLOCKED_WORD_NOT_FOUND', 'That word is not on the list.')
  }
  db.blocked_words = db.blocked_words.filter((w) => w.word !== word)
  save(db)
}

export function testBlockedWords(body: Record<string, unknown>) {
  const db = load()
  const text = typeof body.text === 'string' ? body.text : ''
  if (!text.trim() || text.length > 500) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Paste up to 500 characters of sample text.')
  }
  const extra = db.blocked_words.map((w) => w.word)
  if (typeof body.word === 'string' && body.word.trim()) extra.push(cleanWord(body.word))
  const matches = [...new Set(wordMatches(text, extra))]
  const link =
    /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|ng|co|tv|me|ly|gg|xyz|app|link)\b)/i
  const refused = matches.length > 0 || link.test(text)
  return {
    refused,
    code: refused ? 'COMMENT_FILTERED' : null,
    message: refused
      ? link.test(text) && matches.length === 0
        ? 'Links are not allowed in circles.'
        : 'That comment breaks the community rules.'
      : null,
    matches,
  }
}

// Party chat uses the same blocked words as the circles (D-080).
registerPostingPause((userId) => {
  const ban = load().bans[userId]
  return ban && Date.parse(ban.until) > Date.now() ? ban.until : null
})

registerMessageFilter(
  (text) =>
    wordMatches(
      text,
      load().blocked_words.map((w) => w.word),
    ).length > 0,
)
