// Mock community (spec 8.10): groups, group chat, movie cards, clips, polls, debates, a shared
// watchlist, ratings and reviews, blocks, mutes and reports. The rules the API keeps in
// Increment 11:
// - accounts only for anything that writes; public groups can be read before joining, private
//   groups only by members (anyone else gets GROUP_NOT_FOUND, as for a group that does not exist);
// - a private group is joined only with its invite link's token; owners and admins see the link;
// - owners and admins remove posts and members; only the owner changes roles; the owner cannot
//   leave without handing over;
// - blocked people's posts are hidden from you and they cannot invite you; muted people's posts
//   are folded;
// - reports go to the moderation queue (Studio).
import type {
  CardTitle,
  Debate,
  DebateReply,
  DebateSide,
  Group,
  GroupMember,
  GroupPost,
  GroupRole,
  GroupWatchItem,
  MyReview,
  Person,
  Poll,
  ReportReason,
  Review,
} from '../../lib/api/types.ts'
import { toCardTitle } from '../../lib/api/types.ts'
import { registerAccountData, viewer } from './accounts.ts'
import { findSummary, findTitle } from './catalogue.ts'
import { getClip } from './clips.ts'
import { MockError } from './errors.ts'
import {
  notifyGroupPost,
  PEOPLE,
  readGroupNotice,
  registerBlockCheck,
  registerBlocker,
  registerGroupInvitees,
} from './social.ts'

const STORAGE_KEY = 'afterglow:mock-community:v1'
const MAX_TEXT = 1000
const POST_EVERY_MS = 1500
export const REPORT_REASONS: readonly ReportReason[] = [
  'spoiler',
  'harassment',
  'hate',
  'spam',
  'other',
]

type Author = { id: string; name: string; avatar: Person['avatar'] }

interface StoredPost {
  id: string
  group_id: string
  author: Author
  created_at: string
  spoiler: boolean
  kind: GroupPost['kind']
  text: string
  title_id?: string
  clip_id?: string
  poll?: {
    question: string
    options: { id: string; label: string }[]
    votes: Record<string, string>
  }
  debate?: { take: string; votes: Record<string, DebateSide>; replies: DebateReply[] }
  removed?: boolean
}

interface StoredGroup {
  id: string
  name: string
  description: string
  visibility: 'public' | 'private'
  cover_title: string
  /** user or seed person id → role */
  members: Record<string, GroupRole>
  invite_token: string
  watchlist: { title_id: string; added_by: string; added_at: string }[]
  created_at: string
}

export interface StoredReport {
  id: string
  target: { kind: 'post' | 'review' | 'reply' | 'person'; id: string }
  reason: ReportReason
  note: string
  by: string
  created_at: string
  status: 'open' | 'removed' | 'dismissed'
  excerpt: string
}

interface Db {
  groups: StoredGroup[]
  posts: StoredPost[]
  seeded_for: string[]
  blocks: Record<string, string[]>
  mutes: Record<string, string[]>
  reports: StoredReport[]
  ratings: Record<string, Record<string, number>>
  reviews: (Review & { title_id: string; user_id: string })[]
  last_post: Record<string, number>
}

const empty = (): Db => ({
  groups: [],
  posts: [],
  seeded_for: [],
  blocks: {},
  mutes: {},
  reports: [],
  ratings: {},
  reviews: [],
  last_post: {},
})

let memory: Db | null = null
function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
function load(): Db {
  const s = storage()
  if (!s) return (memory ??= empty())
  try {
    const raw = s.getItem(STORAGE_KEY)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Db>) } : empty()
  } catch {
    return empty()
  }
}
function save(db: Db) {
  const s = storage()
  if (!s) {
    memory = db
    return
  }
  s.setItem(STORAGE_KEY, JSON.stringify(db))
}
function change<T>(fn: (db: Db) => T): T {
  const db = load()
  const out = fn(db)
  save(db)
  return out
}
export function resetCommunity() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`
const iso = (ms: number) => new Date(ms).toISOString()
const person = (id: string): Author => {
  const p = PEOPLE.find((x) => x.id === id) ?? PEOPLE[0]!
  return { id: p.id, name: p.name, avatar: p.avatar }
}

function me(): Author {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to join the community.')
  if (!v.profile) throw new MockError(409, 'PROFILE_REQUIRED', 'Choose who is watching first.')
  return { id: v.user.id, name: v.profile.name, avatar: v.profile.avatar }
}
const maybeMe = (): Author | null => {
  try {
    return me()
  } catch {
    return null
  }
}

// ---- Seed ---------------------------------------------------------------------------------------

function seedWorld(db: Db, userId: string) {
  // Shared public groups exist once; the user is placed in two of them.
  if (!db.groups.some((g) => g.id === 'grp_nollywood')) {
    const t = Date.now()
    const g = (
      id: string,
      name: string,
      description: string,
      visibility: 'public' | 'private',
      cover: string,
      members: Record<string, GroupRole>,
    ): StoredGroup => ({
      id,
      name,
      description,
      visibility,
      cover_title: cover,
      members,
      invite_token: crypto.randomUUID().replace(/-/g, ''),
      watchlist: [],
      created_at: iso(t - 40 * 86_400_000),
    })
    db.groups.push(
      g(
        'grp_nollywood',
        'Nollywood Night Owls',
        'Late-night Nollywood, owambe energy, no spoilers before Sunday.',
        'public',
        'owambe-season',
        {
          per_amaka: 'owner',
          per_tunde: 'admin',
          per_zainab: 'member',
          per_kofi: 'member',
        },
      ),
      g(
        'grp_anime',
        'Anime Fridays',
        'One episode, one debate, every Friday.',
        'public',
        'kitsune-academy',
        {
          per_kofi: 'owner',
          per_mei: 'admin',
          per_luca: 'member',
        },
      ),
      g(
        'grp_seoul',
        'Seoul After Dark',
        'K-drama and Korean thrillers. Tissues provided.',
        'public',
        'rain-on-euljiro',
        {
          per_jiwoo: 'owner',
          per_sofia: 'member',
          per_priya: 'member',
        },
      ),
    )
    const post = (
      group: string,
      author: string,
      minsAgo: number,
      rest: Partial<StoredPost> & Pick<StoredPost, 'kind' | 'text'>,
    ) =>
      db.posts.push({
        id: newId('gp'),
        group_id: group,
        author: person(author),
        created_at: iso(t - minsAgo * 60_000),
        spoiler: false,
        ...rest,
      })
    post('grp_nollywood', 'per_amaka', 600, {
      kind: 'message',
      text: 'Welcome in! Introduce yourself with your all-time favourite Nollywood film.',
    })
    post('grp_nollywood', 'per_tunde', 300, {
      kind: 'title',
      text: 'Saturday pick?',
      title_id: 'danfo-diaries',
    })
    post('grp_nollywood', 'per_zainab', 200, {
      kind: 'poll',
      text: '',
      poll: {
        question: 'What should we watch together this weekend?',
        options: [
          { id: 'a', label: 'Owambe Season' },
          { id: 'b', label: 'Danfo Diaries' },
          { id: 'c', label: 'Okada Kings' },
        ],
        votes: { per_amaka: 'a', per_kofi: 'b', per_tunde: 'a' },
      },
    })
    post('grp_nollywood', 'per_kofi', 120, {
      kind: 'debate',
      text: '',
      debate: {
        take: 'Hot take: the best Nollywood films are the slow ones.',
        votes: { per_amaka: 'disagree', per_tunde: 'agree', per_zainab: 'agree' },
        replies: [
          {
            id: newId('dr'),
            side: 'agree',
            author: person('per_tunde'),
            text: 'Give the story room to breathe. That’s where the feeling lives.',
            created_at: iso(t - 110 * 60_000),
          },
          {
            id: newId('dr'),
            side: 'disagree',
            author: person('per_amaka'),
            text: 'Pace is part of the craft. Nobody needs a 20-minute wedding scene.',
            created_at: iso(t - 100 * 60_000),
          },
        ],
      },
    })
    post('grp_nollywood', 'per_tunde', 45, {
      kind: 'message',
      text: 'That twist in the last act though…',
      spoiler: true,
    })
    post('grp_anime', 'per_mei', 500, {
      kind: 'title',
      text: 'This week’s episode',
      title_id: 'kitsune-academy',
    })
    post('grp_anime', 'per_luca', 90, {
      kind: 'message',
      text: 'The soundtrack in episode two is unreal.',
    })
    post('grp_seoul', 'per_jiwoo', 240, {
      kind: 'message',
      text: 'Rewatching the rooftop scene for the fifth time.',
    })
    for (const id of ['owambe-season', 'danfo-diaries']) {
      db.groups[0]!.watchlist.push({
        title_id: id,
        added_by: 'Amaka',
        added_at: iso(t - 86_400_000),
      })
    }
  }
  if (db.seeded_for.includes(userId)) return
  db.seeded_for.push(userId)
  for (const g of db.groups) {
    if (g.id === 'grp_nollywood' || g.id === 'grp_anime') g.members[userId] = 'member'
  }
}

function withSeed<T>(fn: (db: Db, who: Author | null) => T): T {
  const who = maybeMe()
  return change((db) => {
    if (who) seedWorld(db, who.id)
    else if (!db.groups.length) seedWorld(db, '__nobody__')
    return fn(db, who)
  })
}

// ---- Views --------------------------------------------------------------------------------------

function cover(id: string): CardTitle {
  const t = findSummary(id) ?? findSummary('owambe-season')
  if (!t) throw new MockError(500, 'INTERNAL', 'Catalogue missing.')
  return toCardTitle(t)
}

function groupView(g: StoredGroup, userId: string | null): Group {
  const role = userId ? (g.members[userId] ?? null) : null
  const ids = Object.keys(g.members)
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    visibility: g.visibility,
    role,
    members_count: ids.length,
    members_preview: ids.slice(0, 5).map((id) => memberAuthor(id)),
    cover: cover(g.cover_title),
    invite_path:
      role === 'owner' || role === 'admin' ? `/groups/join/${g.id}.${g.invite_token}` : null,
    created_at: g.created_at,
  }
}

/** Members are seed people or accounts; accounts keep the name they joined with. */
const accountNames = new Map<string, Author>()
function memberAuthor(id: string): Author {
  if (PEOPLE.some((p) => p.id === id)) return person(id)
  const v = viewer()
  if (v && v.user.id === id && v.profile) {
    const a = { id, name: v.profile.name, avatar: v.profile.avatar }
    accountNames.set(id, a)
    return a
  }
  return accountNames.get(id) ?? { id, name: 'Member', avatar: 'ember' as const }
}

function findGroup(db: Db, id: string, userId: string | null): StoredGroup {
  const g = db.groups.find((x) => x.id === id)
  if (!g || (g.visibility === 'private' && !(userId && g.members[userId]))) {
    throw new MockError(404, 'GROUP_NOT_FOUND', 'That group was not found.')
  }
  return g
}
function requireMember(g: StoredGroup, userId: string): GroupRole {
  const r = g.members[userId]
  if (!r) throw new MockError(403, 'GROUP_NOT_MEMBER', 'Join the group first.')
  return r
}
function requireStaff(g: StoredGroup, userId: string) {
  const r = requireMember(g, userId)
  if (r === 'member')
    throw new MockError(403, 'GROUP_ADMIN_ONLY', 'Only owners and admins can do that.')
  return r
}

function pollView(p: NonNullable<StoredPost['poll']>, userId: string | null): Poll {
  const votes = Object.values(p.votes)
  return {
    question: p.question,
    options: p.options.map((o) => ({ ...o, votes: votes.filter((v) => v === o.id).length })),
    my_vote: userId ? (p.votes[userId] ?? null) : null,
    total: votes.length,
  }
}
function debateView(d: NonNullable<StoredPost['debate']>, userId: string | null): Debate {
  const votes = Object.values(d.votes)
  return {
    take: d.take,
    agree: votes.filter((v) => v === 'agree').length,
    disagree: votes.filter((v) => v === 'disagree').length,
    my_side: userId ? (d.votes[userId] ?? null) : null,
    replies: {
      agree: d.replies.filter((r) => r.side === 'agree').length,
      disagree: d.replies.filter((r) => r.side === 'disagree').length,
    },
  }
}

function postView(p: StoredPost, userId: string | null): GroupPost | null {
  const base = {
    id: p.id,
    group_id: p.group_id,
    author: p.author,
    mine: !!userId && p.author.id === userId,
    created_at: p.created_at,
    spoiler: p.spoiler,
    text: p.text,
  }
  switch (p.kind) {
    case 'message':
      return { ...base, kind: 'message' }
    case 'title': {
      const t = p.title_id ? findSummary(p.title_id) : null
      if (!t) return null
      return {
        ...base,
        kind: 'title',
        title: { ...toCardTitle(t), year: t.year, runtime_min: t.runtime_min },
      }
    }
    case 'clip': {
      try {
        const c = getClip(p.clip_id ?? '')
        return {
          ...base,
          kind: 'clip',
          clip: {
            id: c.id,
            title: c.title,
            start_sec: c.start_sec,
            end_sec: c.end_sec,
            caption: c.caption,
            share_path: c.share_path,
          },
        }
      } catch {
        return null
      }
    }
    case 'poll':
      return p.poll ? { ...base, kind: 'poll', poll: pollView(p.poll, userId) } : null
    case 'debate':
      return p.debate ? { ...base, kind: 'debate', debate: debateView(p.debate, userId) } : null
  }
}

// ---- Groups -------------------------------------------------------------------------------------

export function listGroups(scope: string): Group[] {
  return withSeed((db, who) => {
    if (scope === 'mine') {
      if (!who) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to see your groups.')
      return db.groups.filter((g) => g.members[who.id]).map((g) => groupView(g, who.id))
    }
    if (scope !== 'discover') throw new MockError(422, 'VALIDATION_ERROR', 'Unknown scope.')
    return db.groups
      .filter((g) => g.visibility === 'public' && !(who && g.members[who.id]))
      .map((g) => groupView(g, who?.id ?? null))
  })
}

export function getGroup(id: string): Group {
  // Guests can find public groups, not use them (spec 8.2).
  me()
  return withSeed((db, who) => groupView(findGroup(db, id, who?.id ?? null), who?.id ?? null))
}

export function createGroup(body: Record<string, unknown>): Group {
  const who = me()
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (name.length < 3 || name.length > 60) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Give the group a name of 3 to 60 characters.')
  }
  const visibility = body.visibility === 'public' ? 'public' : 'private'
  const description =
    typeof body.description === 'string' ? body.description.trim().slice(0, 280) : ''
  const coverId =
    typeof body.cover_title_id === 'string' && findSummary(body.cover_title_id)
      ? body.cover_title_id
      : 'owambe-season'
  return withSeed((db) => {
    const g: StoredGroup = {
      id: newId('grp'),
      name,
      description,
      visibility,
      cover_title: findSummary(coverId)!.id,
      members: { [who.id]: 'owner' },
      invite_token: crypto.randomUUID().replace(/-/g, ''),
      watchlist: [],
      created_at: iso(Date.now()),
    }
    db.groups.push(g)
    return groupView(g, who.id)
  })
}

export function joinGroup(id: string, token: string | null): Group {
  const who = me()
  return withSeed((db) => {
    const g = db.groups.find((x) => x.id === id)
    if (!g) throw new MockError(404, 'GROUP_NOT_FOUND', 'That group was not found.')
    if (g.visibility === 'private' && token !== g.invite_token && !g.members[who.id]) {
      throw new MockError(404, 'GROUP_INVITE_INVALID', 'This invite link is not valid any more.')
    }
    g.members[who.id] ??= 'member'
    accountNames.set(who.id, who)
    return groupView(g, who.id)
  })
}

export function leaveGroup(id: string): void {
  const who = me()
  withSeed((db) => {
    const g = findGroup(db, id, who.id)
    const role = requireMember(g, who.id)
    if (role === 'owner') {
      throw new MockError(
        409,
        'OWNER_CANNOT_LEAVE',
        'Make someone else the owner before you leave.',
      )
    }
    delete g.members[who.id]
  })
}

export function regenerateInvite(id: string): Group {
  const who = me()
  return withSeed((db) => {
    const g = findGroup(db, id, who.id)
    requireStaff(g, who.id)
    g.invite_token = crypto.randomUUID().replace(/-/g, '')
    return groupView(g, who.id)
  })
}

export function listMembers(id: string): GroupMember[] {
  // Guests can find public groups, not use them (spec 8.2).
  me()
  return withSeed((db, who) => {
    const g = findGroup(db, id, who?.id ?? null)
    return Object.entries(g.members).map(([mid, role]) => ({
      ...memberAuthor(mid),
      role,
      you: mid === who?.id,
    }))
  })
}

export function setMemberRole(id: string, memberId: string, role: unknown): GroupMember[] {
  const who = me()
  withSeed((db) => {
    const g = findGroup(db, id, who.id)
    if (requireMember(g, who.id) !== 'owner') {
      throw new MockError(403, 'GROUP_OWNER_ONLY', 'Only the owner changes roles.')
    }
    if (!g.members[memberId] || memberId === who.id) {
      throw new MockError(404, 'MEMBER_NOT_FOUND', 'That member was not found.')
    }
    if (role === 'owner') {
      g.members[memberId] = 'owner'
      g.members[who.id] = 'admin'
    } else if (role === 'admin' || role === 'member') {
      g.members[memberId] = role
    } else throw new MockError(422, 'VALIDATION_ERROR', 'Unknown role.')
  })
  return listMembers(id)
}

export function removeMember(id: string, memberId: string): GroupMember[] {
  const who = me()
  withSeed((db) => {
    const g = findGroup(db, id, who.id)
    const role = requireStaff(g, who.id)
    const target = g.members[memberId]
    if (!target || memberId === who.id)
      throw new MockError(404, 'MEMBER_NOT_FOUND', 'That member was not found.')
    if (target === 'owner' || (target === 'admin' && role !== 'owner')) {
      throw new MockError(403, 'GROUP_OWNER_ONLY', 'Only the owner can remove admins.')
    }
    delete g.members[memberId]
  })
  return listMembers(id)
}

// ---- Posts --------------------------------------------------------------------------------------

export function listPosts(id: string): {
  items: (GroupPost & { folded?: boolean })[]
  last_event_id: string
} {
  // Guests can find public groups, not use them (spec 8.2).
  me()
  return withSeed((db, who) => {
    const g = findGroup(db, id, who?.id ?? null)
    const blocked = new Set(who ? (db.blocks[who.id] ?? []) : [])
    const muted = new Set(who ? (db.mutes[who.id] ?? []) : [])
    const items = db.posts
      .filter((p) => p.group_id === g.id && !p.removed && !blocked.has(p.author.id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((p) => {
        const v = postView(p, who?.id ?? null)
        return v && (muted.has(p.author.id) ? { ...v, folded: true } : v)
      })
      .filter((p): p is GroupPost => p !== null)
    // Reading the group reads its "N new posts" notice (D-146).
    if (who && g.members[who.id]) readGroupNotice(who.id, g.id)
    // The preview's channels are in-page (no stored events), so there is nothing to resume from.
    return { items, last_event_id: '' }
  })
}

export function createPost(id: string, body: Record<string, unknown>): GroupPost {
  const who = me()
  return withSeed((db) => {
    const g = findGroup(db, id, who.id)
    requireMember(g, who.id)
    const now = Date.now()
    if (now - (db.last_post[who.id] ?? 0) < POST_EVERY_MS) {
      throw new MockError(429, 'SLOW_MODE', 'Slow down a little.')
    }
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (text.length > MAX_TEXT)
      throw new MockError(422, 'VALIDATION_ERROR', `Write up to ${MAX_TEXT} characters.`)
    const kind = body.kind
    const p: StoredPost = {
      id: newId('gp'),
      group_id: g.id,
      author: who,
      created_at: iso(now),
      spoiler: body.spoiler === true,
      kind: 'message',
      text,
    }
    if (kind === 'message' || kind === undefined) {
      if (!text) throw new MockError(422, 'VALIDATION_ERROR', 'Write a message.')
    } else if (kind === 'title') {
      const t = typeof body.title_id === 'string' ? findSummary(body.title_id) : null
      if (!t) throw new MockError(422, 'VALIDATION_ERROR', 'Choose a title to share.')
      p.kind = 'title'
      p.title_id = t.id
    } else if (kind === 'clip') {
      const clipId = typeof body.clip_id === 'string' ? body.clip_id : ''
      getClip(clipId)
      p.kind = 'clip'
      p.clip_id = clipId
    } else if (kind === 'poll') {
      const question = typeof body.question === 'string' ? body.question.trim() : ''
      const raw = Array.isArray(body.options) ? body.options : []
      const options = raw
        .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
        .map((o, i) => ({ id: String.fromCharCode(97 + i), label: o.trim().slice(0, 80) }))
      if (!question || options.length < 2 || options.length > 6) {
        throw new MockError(422, 'VALIDATION_ERROR', 'A poll needs a question and 2 to 6 options.')
      }
      p.kind = 'poll'
      p.poll = { question: question.slice(0, 200), options, votes: {} }
    } else if (kind === 'debate') {
      const take = typeof body.take === 'string' ? body.take.trim() : ''
      if (take.length < 5) throw new MockError(422, 'VALIDATION_ERROR', 'Write your hot take.')
      p.kind = 'debate'
      p.debate = { take: take.slice(0, 280), votes: {}, replies: [] }
    } else throw new MockError(422, 'VALIDATION_ERROR', 'Unknown post kind.')
    db.last_post[who.id] = now
    db.posts.push(p)
    // The other members hear about it, unless they muted or blocked the author (D-146).
    const told = Object.keys(g.members).filter(
      (m) =>
        m !== who.id &&
        !(db.mutes[m] ?? []).includes(who.id) &&
        !(db.blocks[m] ?? []).includes(who.id),
    )
    const preview =
      p.kind === 'message'
        ? p.spoiler
          ? 'Spoiler hidden'
          : text.slice(0, 120)
        : p.kind === 'poll'
          ? `Poll: ${p.poll?.question ?? ''}`
          : p.kind === 'debate'
            ? 'started a debate'
            : 'shared a film'
    notifyGroupPost(told, g, who, preview)
    return postView(p, who.id)!
  })
}

export function deletePost(groupId: string, postId: string): void {
  const who = me()
  withSeed((db) => {
    const g = findGroup(db, groupId, who.id)
    const role = requireMember(g, who.id)
    const p = db.posts.find((x) => x.id === postId && x.group_id === g.id && !x.removed)
    if (!p) throw new MockError(404, 'POST_NOT_FOUND', 'That post was not found.')
    if (p.author.id !== who.id && role === 'member') {
      throw new MockError(403, 'GROUP_ADMIN_ONLY', 'Only owners and admins can remove posts.')
    }
    p.removed = true
  })
}

function findPost(db: Db, groupId: string, postId: string, userId: string) {
  const g = findGroup(db, groupId, userId)
  requireMember(g, userId)
  const p = db.posts.find((x) => x.id === postId && x.group_id === g.id && !x.removed)
  if (!p) throw new MockError(404, 'POST_NOT_FOUND', 'That post was not found.')
  return p
}

export function votePoll(groupId: string, postId: string, option: unknown): GroupPost {
  const who = me()
  return withSeed((db) => {
    const p = findPost(db, groupId, postId, who.id)
    if (!p.poll) throw new MockError(404, 'POST_NOT_FOUND', 'That poll was not found.')
    if (typeof option !== 'string' || !p.poll.options.some((o) => o.id === option)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Pick one of the options.')
    }
    p.poll.votes[who.id] = option
    return postView(p, who.id)!
  })
}

export function voteDebate(groupId: string, postId: string, side: unknown): GroupPost {
  const who = me()
  return withSeed((db) => {
    const p = findPost(db, groupId, postId, who.id)
    if (!p.debate) throw new MockError(404, 'POST_NOT_FOUND', 'That debate was not found.')
    if (side !== 'agree' && side !== 'disagree') {
      throw new MockError(422, 'VALIDATION_ERROR', 'Choose Agree or Disagree.')
    }
    p.debate.votes[who.id] = side
    return postView(p, who.id)!
  })
}

export function debateReplies(groupId: string, postId: string): { items: DebateReply[] } {
  const who = me()
  return withSeed((db) => {
    const p = findPost(db, groupId, postId, who.id)
    if (!p.debate) throw new MockError(404, 'POST_NOT_FOUND', 'That debate was not found.')
    const blocked = new Set(db.blocks[who.id] ?? [])
    return { items: p.debate.replies.filter((r) => !blocked.has(r.author.id)) }
  })
}

export function replyDebate(
  groupId: string,
  postId: string,
  body: Record<string, unknown>,
): DebateReply {
  const who = me()
  return withSeed((db) => {
    const p = findPost(db, groupId, postId, who.id)
    if (!p.debate) throw new MockError(404, 'POST_NOT_FOUND', 'That debate was not found.')
    const side = body.side
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (side !== 'agree' && side !== 'disagree') {
      throw new MockError(422, 'VALIDATION_ERROR', 'Reply on the Agree or Disagree side.')
    }
    if (!text || text.length > 500)
      throw new MockError(422, 'VALIDATION_ERROR', 'Write up to 500 characters.')
    const r: DebateReply = { id: newId('dr'), side, author: who, text, created_at: iso(Date.now()) }
    p.debate.replies.push(r)
    p.debate.votes[who.id] ??= side
    return r
  })
}

// ---- Shared watchlist ---------------------------------------------------------------------------

export function groupWatchlist(id: string): { items: GroupWatchItem[] } {
  // Guests can find public groups, not use them (spec 8.2).
  me()
  return withSeed((db, who) => {
    const g = findGroup(db, id, who?.id ?? null)
    return {
      items: g.watchlist
        .map((w) => {
          const t = findSummary(w.title_id)
          return t ? { title: toCardTitle(t), added_by: w.added_by, added_at: w.added_at } : null
        })
        .filter((x): x is GroupWatchItem => x !== null),
    }
  })
}

export function setGroupWatchlist(
  id: string,
  titleId: string,
  on: boolean,
): { items: GroupWatchItem[] } {
  const who = me()
  withSeed((db) => {
    const g = findGroup(db, id, who.id)
    requireMember(g, who.id)
    const t = findSummary(titleId)
    if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
    g.watchlist = g.watchlist.filter((w) => w.title_id !== t.id)
    if (on) g.watchlist.unshift({ title_id: t.id, added_by: who.name, added_at: iso(Date.now()) })
  })
  return groupWatchlist(id)
}

registerGroupInvitees((groupId, userId) =>
  withSeed((db) => {
    const g = db.groups.find((x) => x.id === groupId)
    if (!g || !g.members[userId]) return null
    const blocked = new Set(db.blocks[userId] ?? [])
    return Object.keys(g.members).filter(
      (id) => id !== userId && PEOPLE.some((p) => p.id === id) && !blocked.has(id),
    )
  }),
)

// ---- Blocks, mutes, reports ---------------------------------------------------------------------

export function listSafety(): { blocked: Author[]; muted: Author[] } {
  const who = me()
  const db = load()
  return {
    blocked: (db.blocks[who.id] ?? []).map(memberAuthor),
    muted: (db.mutes[who.id] ?? []).map(memberAuthor),
  }
}

export function setSafety(kind: 'block' | 'mute', personId: string, on: boolean) {
  const who = me()
  if (personId === who.id)
    throw new MockError(422, 'VALIDATION_ERROR', 'You can’t do that to yourself.')
  if (!PEOPLE.some((p) => p.id === personId)) {
    throw new MockError(404, 'PERSON_NOT_FOUND', 'That person was not found.')
  }
  change((db) => {
    const map = kind === 'block' ? db.blocks : db.mutes
    const list = (map[who.id] ?? []).filter((x) => x !== personId)
    if (on) list.push(personId)
    map[who.id] = list
  })
  return listSafety()
}

// Parties hide invites and chat from people you blocked, and block from party chat.
registerBlockCheck((userId, personId) => (load().blocks[userId] ?? []).includes(personId))
registerBlocker((userId, personId) =>
  change((db) => {
    const list = (db.blocks[userId] ?? []).filter((x) => x !== personId)
    db.blocks[userId] = [...list, personId]
  }),
)

export function report(body: Record<string, unknown>): { id: string } {
  const who = me()
  const target = body.target as { kind?: unknown; id?: unknown } | undefined
  const kinds = ['post', 'review', 'reply', 'person'] as const
  if (
    !target ||
    !kinds.includes(target.kind as (typeof kinds)[number]) ||
    typeof target.id !== 'string'
  ) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Say what you are reporting.')
  }
  if (!REPORT_REASONS.includes(body.reason as ReportReason)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose a reason.')
  }
  return change((db) => {
    const excerpt =
      target.kind === 'post'
        ? (db.posts.find((p) => p.id === target.id)?.text ?? '')
        : target.kind === 'review'
          ? (db.reviews.find((r) => r.id === target.id)?.body ?? '')
          : ''
    const r: StoredReport = {
      id: newId('rep'),
      target: { kind: target.kind as StoredReport['target']['kind'], id: target.id as string },
      reason: body.reason as ReportReason,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '',
      by: who.id,
      created_at: iso(Date.now()),
      status: 'open',
      excerpt: excerpt.slice(0, 200),
    }
    db.reports.push(r)
    return { id: r.id }
  })
}

/** Studio's moderation queue reads and resolves reports (staff checks live in the studio mock). */
export function reportsQueue(): StoredReport[] {
  return [...load().reports].reverse()
}
export function resolveReport(id: string, action: 'remove' | 'dismiss'): StoredReport {
  return change((db) => {
    const r = db.reports.find((x) => x.id === id)
    if (!r) throw new MockError(404, 'REPORT_NOT_FOUND', 'That report was not found.')
    r.status = action === 'remove' ? 'removed' : 'dismissed'
    if (action === 'remove') {
      if (r.target.kind === 'post') {
        const p = db.posts.find((x) => x.id === r.target.id)
        if (p) p.removed = true
      } else if (r.target.kind === 'review') {
        db.reviews = db.reviews.filter((x) => x.id !== r.target.id)
      }
    }
    return r
  })
}

// ---- Ratings and reviews ------------------------------------------------------------------------

export function myReview(titleId: string): MyReview {
  const who = me()
  const t = findTitle(titleId)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  const db = load()
  const review = db.reviews.find((r) => r.title_id === t.id && r.user_id === who.id) ?? null
  return { rating: db.ratings[who.id]?.[t.id] ?? null, review: review && stripReview(review) }
}

function stripReview(r: Review & { title_id: string; user_id: string }): Review {
  const { title_id: _t, user_id: _u, ...rest } = r
  void _t
  void _u
  return rest
}

export function setRating(titleId: string, value: unknown): MyReview {
  const who = me()
  const t = findTitle(titleId)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 5) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Rate from 1 to 5 stars.')
  }
  change((db) => {
    ;(db.ratings[who.id] ??= {})[t.id] = n
  })
  return myReview(titleId)
}

export function saveReview(titleId: string, body: Record<string, unknown>): MyReview {
  const who = me()
  const t = findTitle(titleId)
  if (!t) throw new MockError(404, 'TITLE_NOT_FOUND', 'That title was not found.')
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (text.length < 10 || text.length > 2000) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Write 10 to 2,000 characters.')
  }
  const rating = load().ratings[who.id]?.[t.id]
  if (!rating) throw new MockError(422, 'RATING_REQUIRED', 'Rate the title first.')
  change((db) => {
    db.reviews = db.reviews.filter((r) => !(r.title_id === t.id && r.user_id === who.id))
    db.reviews.push({
      id: newId('rev'),
      title_id: t.id,
      user_id: who.id,
      author: who.name,
      rating,
      body: text,
      spoiler: body.spoiler === true,
      created_at: iso(Date.now()),
    })
  })
  return myReview(titleId)
}

export function deleteReview(titleId: string): MyReview {
  const who = me()
  change((db) => {
    db.reviews = db.reviews.filter((r) => !(r.title_id === titleId && r.user_id === who.id))
  })
  return myReview(titleId)
}

/** Reviews from accounts, newest first, for the title's reviews list. */
export function accountReviews(titleId: string): Review[] {
  const t = findTitle(titleId)
  if (!t) return []
  return load()
    .reviews.filter((r) => r.title_id === t.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(stripReview)
}

registerAccountData({
  exportFor: (userId) => {
    const db = load()
    return {
      groups: db.groups
        .filter((g) => g.members[userId])
        .map((g) => ({ id: g.id, name: g.name, role: g.members[userId] })),
      group_posts: db.posts
        .filter((p) => p.author.id === userId)
        .map((p) => ({ group_id: p.group_id, kind: p.kind, text: p.text, at: p.created_at })),
      ratings: db.ratings[userId] ?? {},
      reviews: db.reviews
        .filter((r) => r.user_id === userId)
        .map((r) => ({ title_id: r.title_id, rating: r.rating, body: r.body })),
      blocked: db.blocks[userId] ?? [],
      muted: db.mutes[userId] ?? [],
    }
  },
  remove: (userId) =>
    change((db) => {
      for (const g of db.groups) delete g.members[userId]
      db.groups = db.groups.filter((g) => Object.keys(g.members).length > 0)
      db.posts = db.posts.filter((p) => p.author.id !== userId)
      db.reviews = db.reviews.filter((r) => r.user_id !== userId)
      delete db.ratings[userId]
      delete db.blocks[userId]
      delete db.mutes[userId]
      db.seeded_for = db.seeded_for.filter((x) => x !== userId)
    }),
})
