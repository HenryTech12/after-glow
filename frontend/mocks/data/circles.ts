// Mock Movie Circles (spec 8.8). Every title has a public circle whose seeded comments are
// spread across the preview stream. The rules the API keeps in Increment 9:
// - only comments up to the viewer's position are returned (the spoiler-safe window), with a
//   count of what stays hidden;
// - "After the credits" opens only once the viewer has (nearly) finished;
// - posting needs an account, is rate-limited and filtered; a Private comment is a note only its
//   author sees, Anonymous drops the name, Public shows the profile name.
import type { CircleComment, CircleMode, CircleThread, CircleWindow } from '../../lib/api/types.ts'
import { rngFor } from '../../lib/art/random.ts'
import { registerAccountData, settingsOf, viewer } from './accounts.ts'
import { findSummary } from './catalogue.ts'
import { MockError } from './errors.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'
import { PEOPLE } from './social.ts'

const STORAGE_KEY = 'afterglow:mock-circles:v1'
const WINDOW_SEC = 300
const MAX_TEXT = 400
const POST_EVERY_MS = 5000
const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const
/** Words the filter refuses (stand-in for the moderation word lists of Increment 11). */
const BLOCKED = ['spoiler alert: the killer', 'kill yourself', 'idiot']

interface Stored {
  comments: (CircleComment & { author_user: string | null; liked_by: string[] })[]
  reactions: Record<string, Record<string, number>>
  last_post: Record<string, number>
  /** Who liked each seeded comment (their base count comes from the seed). */
  seed_likes: Record<string, string[]>
}

const empty = (): Stored => ({ comments: [], reactions: {}, last_post: {}, seed_likes: {} })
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
  q: { to: number; from?: number; thread?: string; episode_id?: string | null; unlocked?: boolean },
): CircleWindow {
  const title = requireTitle(titleId)
  const thread: CircleThread = q.thread === 'after_credits' ? 'after_credits' : 'scene'
  if (!Number.isFinite(q.to) || q.to < 0) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Send the position you have reached.')
  }
  if (thread === 'after_credits' && !q.unlocked) {
    throw new MockError(403, 'CIRCLE_LOCKED', 'After the credits opens when you finish the film.')
  }
  const me = viewer()?.user.id ?? null
  const db = load()
  const episode = q.episode_id ?? null
  const all = [...seeded(title.id), ...db.comments.filter((c) => c.title_id === title.id)]
    .filter(
      (c) =>
        c.thread === thread &&
        (c.episode_id ?? null) === (thread === 'scene' ? episode : c.episode_id),
    )
    // Private comments are notes: only their author gets them.
    .filter(
      (c) =>
        c.visibility !== 'private' ||
        db.comments.some((x) => x.id === c.id && x.author_user === me),
    )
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
    thread === 'after_credits'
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
      thread === 'after_credits' ? 0 : all.filter((c) => c.movie_time_sec > q.to).length,
    viewers: viewersNow(title.id),
    reactions: REACTIONS.map((emoji) => ({ emoji, count: counts[emoji] ?? 0 })),
  }
}

export function postComment(titleId: string, body: Record<string, unknown>): CircleComment {
  const title = requireTitle(titleId)
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to join the conversation.')
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > MAX_TEXT) {
    throw new MockError(422, 'VALIDATION_ERROR', `Write up to ${MAX_TEXT} characters.`)
  }
  const lower = text.toLowerCase()
  if (BLOCKED.some((w) => lower.includes(w))) {
    throw new MockError(422, 'COMMENT_FILTERED', 'That comment breaks the community rules.')
  }
  const at = Number(body.movie_time_sec)
  if (!Number.isFinite(at) || at < 0 || at > title.runtime_min * 60) {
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

export function deleteComment(commentId: string): void {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in first.')
  const db = load()
  const c = db.comments.find((x) => x.id === commentId)
  if (!c || c.author_user !== v.user.id) {
    throw new MockError(404, 'COMMENT_NOT_FOUND', 'That comment was not found.')
  }
  db.comments = db.comments.filter((x) => x.id !== commentId)
  save(db)
}

/** Reactions arrive batched: counts per emoji since the last send. */
export function addReactions(titleId: string, body: Record<string, unknown>): void {
  const title = requireTitle(titleId)
  if (!viewer()) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to react.')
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
