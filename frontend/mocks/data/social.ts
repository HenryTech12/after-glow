// Mock social "server": people, watch parties (spec 8.9) and notifications (spec 8.14).
// Like the accounts mock it runs in-process and keeps its state in this browser's localStorage
// (D-028, D-042). The rules are the real ones the API will enforce in Increment 10: accounts
// only, join by accepted invite or a valid code, codes stored hashed and rate-limited, the same
// "not found" for a party you may not see as for one that does not exist, host-only controls,
// and a per-viewer age check.
import type {
  AppNotification,
  AvatarKey,
  NotificationCategory,
  NotificationKind,
  Party,
  PartyMessage,
  PartyPlayback,
  PartyQueueItem,
  PartyRecap,
  PartyRole,
  PartyStatus,
  Person,
} from '../../lib/api/types.ts'
import { toCardTitle } from '../../lib/api/types.ts'
import { checkPartyCode, generatePartyCode } from '../../lib/party/code.ts'
import { allowedFor, registerAccountData, settingsOf, viewer } from './accounts.ts'
import { findSummary } from './catalogue.ts'
import { MockError } from './errors.ts'
import { SAMPLE_MEDIA } from './sample-media.ts'

const STORAGE_KEY = 'afterglow:mock-social:v1'
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** A party ends this long after the film would have finished, if the host does not end it. */
const END_GRACE_MS = 30 * MIN
const CODE_FAILURES = 5
const CODE_WINDOW_MS = 10 * MIN
const MAX_INVITEES = 30
const MAX_EMAILS = 10
const MAX_MEMBERS = 10
const VIDEO_SLOTS = 8
const CALL_TOKEN_MS = 4 * HOUR
const MAX_MESSAGE = 500
const SLOW_MODE_MS = 1500
const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const
export type ReactionEmoji = (typeof REACTIONS)[number]
export const PARTY_REACTIONS: readonly string[] = REACTIONS

// ---- People -------------------------------------------------------------------------------------

/** Original seed people: the friends and community members every preview account meets. */
export const PEOPLE: readonly { id: string; name: string; avatar: AvatarKey }[] = [
  { id: 'per_amaka', name: 'Amaka', avatar: 'gold' },
  { id: 'per_tunde', name: 'Tunde', avatar: 'ember' },
  { id: 'per_jiwoo', name: 'Ji-woo', avatar: 'sea' },
  { id: 'per_priya', name: 'Priya', avatar: 'leaf' },
  { id: 'per_kofi', name: 'Kofi', avatar: 'night' },
  { id: 'per_sofia', name: 'Sofia', avatar: 'ivory' },
  { id: 'per_hassan', name: 'Hassan', avatar: 'sea' },
  { id: 'per_mei', name: 'Mei', avatar: 'gold' },
  { id: 'per_zainab', name: 'Zainab', avatar: 'leaf' },
  { id: 'per_luca', name: 'Luca', avatar: 'night' },
]
const FRIENDS = ['per_amaka', 'per_tunde', 'per_jiwoo', 'per_priya', 'per_kofi', 'per_sofia']

interface Who {
  id: string
  name: string
  avatar: AvatarKey
  kind: 'user' | 'person'
}

function personWho(id: string): Who {
  const p = PEOPLE.find((x) => x.id === id)
  if (!p) throw new MockError(404, 'PERSON_NOT_FOUND', 'That person was not found.')
  return { ...p, kind: 'person' }
}

// ---- Storage ------------------------------------------------------------------------------------

interface NotificationRecord {
  id: string
  kind: NotificationKind
  title: string
  body: string
  href: string
  created_at: string
  read: boolean
  party_id: string | null
  /** Derived notifications are made once; this key stops a repeat. */
  key: string
  /** Grouped notices count their events (D-146). */
  count?: number
}

interface UserSocial {
  seeded: boolean
  following: string[]
  notifications: NotificationRecord[]
  /** Parties this user asked to be reminded about. */
  reminders: string[]
  code_failures: number[]
}

interface Invite {
  user_id: string
  status: 'pending' | 'accepted' | 'declined'
  from: string
  created_at: string
  /** From someone the invitee doesn't follow: a Party request (D-083). */
  request?: boolean
}

interface Member extends Who {
  joined_at: string
  muted: boolean
}

interface PartyRecord {
  id: string
  title_id: string
  host: Who
  starts_at: string
  /** The title's running time; with END_GRACE_MS it decides when the party ends on its own. */
  runtime_sec: number
  cancelled: boolean
  ended_at: string | null
  members: Member[]
  invites: Invite[]
  invited_people: string[]
  requests: Who[]
  locked: boolean
  approve_code_joins: boolean
  shared_control: boolean
  code: string
  code_hash: string
  playback: PartyPlayback
  messages: PartyMessage[]
  reactions: Record<string, number>
  /** Seeded parties whose host is a seed person: the mock plays the host's part. */
  simulated: boolean
  removed: string[]
  /** Email invites, as the host sees them (masked), and whether the household was invited. */
  invited_emails?: string[]
  household?: boolean
  /** Chat messages held after reports, and who reported each. */
  hidden_messages?: string[]
  message_reports?: Record<string, string[]>
  /** What moderators see of each report, and where Studio left the message (D-084). */
  report_details?: Record<string, { reason: string; note: string; resolved: boolean }[]>
  moderation?: Record<string, 'visible' | 'held' | 'hidden'>
}

interface Db {
  users: Record<string, UserSocial>
  parties: PartyRecord[]
}

const empty = (): Db => ({ users: {}, parties: [] })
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

/** Test helper: forget all social state. */
export function resetSocial() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

/** The clock the mock reads; tests move it. */
let clock: () => number = () => Date.now()
export function setSocialClock(fn: (() => number) | null) {
  clock = fn ?? (() => Date.now())
}
const now = () => clock()
const iso = (ms: number) => new Date(ms).toISOString()
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`

// ---- Codes --------------------------------------------------------------------------------------

export { generatePartyCode }

/** Codes are looked up by hash, so a stored hash cannot be turned back into a code. */
function hashCode(code: string): string {
  // FNV-1a over the canonical code, twice with different seeds: a stand-in for the server's
  // keyed hash (HMAC-SHA-256 with a secret in Increment 10), synchronous so lookups stay simple.
  let a = 0x811c9dc5
  let b = 0x01000193 ^ 0x5bd1e995
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x01000193 ^ 0x2f) >>> 0
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

// ---- Viewer -------------------------------------------------------------------------------------

function me(): { who: Who; profileAgeOk: (rating: string) => boolean } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to use watch parties.')
  return {
    who: {
      id: v.user.id,
      name: v.profile?.name ?? v.user.display_name,
      avatar: v.profile?.avatar ?? 'ember',
      kind: 'user',
    },
    profileAgeOk: (rating) => allowedFor(v.profile, rating),
  }
}

function userSocial(db: Db, userId: string): UserSocial {
  db.users[userId] ??= {
    seeded: false,
    following: [...FRIENDS],
    notifications: [],
    reminders: [],
    code_failures: [],
  }
  const u = db.users[userId]
  if (!u.seeded) seedFor(db, userId)
  return u
}

const toPerson = (w: Who, following: string[]): Person => ({
  id: w.id,
  name: w.name,
  avatar: w.avatar,
  following: following.includes(w.id),
})

// ---- Status and playback ------------------------------------------------------------------------

export function partyStatus(
  p: Pick<PartyRecord, 'starts_at' | 'runtime_sec' | 'cancelled' | 'ended_at'>,
  t: number,
): PartyStatus {
  if (p.cancelled) return 'cancelled'
  if (p.ended_at) return 'ended'
  const start = Date.parse(p.starts_at)
  if (t < start) return 'scheduled'
  if (t > start + p.runtime_sec * 1000 + END_GRACE_MS) return 'ended'
  return 'live'
}

/** Where the shared playback is at time `t`, from the last state the host set. */
export function positionAt(playback: PartyPlayback, t: number, duration: number): number {
  const base = playback.position_sec
  const elapsed = playback.playing ? (t - Date.parse(playback.updated_at)) / 1000 : 0
  return Math.min(Math.max(0, base + elapsed), duration)
}

function simulatedPlayback(p: PartyRecord, t: number): PartyPlayback {
  // The seeded host plays the 60-second preview stream on a loop (D-042).
  const elapsed = Math.max(0, (t - Date.parse(p.starts_at)) / 1000)
  return { position_sec: elapsed % SAMPLE_MEDIA.duration_sec, playing: true, updated_at: iso(t) }
}

function currentPlayback(p: PartyRecord, t: number): PartyPlayback {
  if (p.simulated) return simulatedPlayback(p, t)
  return p.playback
}

// ---- Views --------------------------------------------------------------------------------------

function roleOf(p: PartyRecord, userId: string): PartyRole | null {
  if (p.removed.includes(userId)) return null
  if (p.host.kind === 'user' && p.host.id === userId) return 'host'
  if (p.members.some((m) => m.id === userId)) return 'member'
  if (p.requests.some((r) => r.id === userId)) return 'pending'
  const inv = p.invites.find((i) => i.user_id === userId)
  if (inv && inv.status === 'pending') return 'invited'
  return null
}

function recapOf(p: PartyRecord, following: string[]): PartyRecap {
  const top = Object.entries(p.reactions)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([emoji, count]) => ({ emoji, count }))
  const highlights = p.messages
    .filter((m) => m.kind === 'chat' && m.author)
    .slice(-3)
    .map((m) => ({ author: m.author as Person, text: m.text }))
  return {
    attendees: [p.host, ...p.members].map((w) => toPerson(w, following)),
    top_reactions: top,
    highlights,
    peak_moment_sec: Math.round(SAMPLE_MEDIA.duration_sec * 0.62),
  }
}

function view(p: PartyRecord, userId: string, u: UserSocial, ageOk: (r: string) => boolean): Party {
  const t = now()
  const role = roleOf(p, userId)
  if (!role) throw notFound()
  const title = findSummary(p.title_id)
  if (!title) throw notFound()
  const status = partyStatus(p, t)
  const host = role === 'host'
  const eligible = ageOk(title.age_rating)
  return {
    id: p.id,
    title: {
      ...toCardTitle(title),
      runtime_min: title.runtime_min,
      kind: title.kind,
      age_rating: title.age_rating,
    },
    host: toPerson(p.host, u.following),
    role,
    status,
    starts_at: p.starts_at,
    ends_at: iso(Date.parse(p.starts_at) + p.runtime_sec * 1000),
    members: p.members.map((m) => toPerson(m, u.following)),
    invited: [
      ...p.invited_people.map((id) => toPerson(personWho(id), u.following)),
      ...(p.invited_emails ?? []).map((label, i) => ({
        id: `pi_mock${i}`,
        name: label,
        avatar: 'ember' as const,
        following: false,
      })),
    ],
    requests: host ? p.requests.map((r) => toPerson(r, u.following)) : [],
    muted: p.members.filter((m) => m.muted && (host || m.id === userId)).map((m) => m.id),
    locked: p.locked,
    approve_code_joins: p.approve_code_joins,
    shared_control: p.shared_control,
    code: host && (status === 'scheduled' || status === 'live') ? p.code : null,
    code_expires_at:
      host && (status === 'scheduled' || status === 'live')
        ? iso(Date.parse(p.starts_at) + p.runtime_sec * 1000 + END_GRACE_MS)
        : null,
    playback: currentPlayback(p, t),
    server_time: iso(t),
    eligible,
    ineligible_reason: eligible
      ? null
      : `${title.title} is rated ${title.age_rating}, above this profile’s limit.`,
    reminder: u.reminders.includes(p.id),
    request:
      role === 'invited' &&
      !!p.invites.find((i) => i.user_id === userId && i.status === 'pending')?.request,
    recap: status === 'ended' ? recapOf(p, u.following) : null,
    episode_id: null,
    max_members: MAX_MEMBERS,
    me: userId,
    call: kidsProfile()
      ? { available: false, reason: 'KIDS_PROFILE', video_slots: 0 }
      : { available: true, reason: null, video_slots: VIDEO_SLOTS },
  }
}

function kidsProfile(): boolean {
  return viewer()?.profile?.kids === true
}

/** "a•••@example.com": what the host sees of an email invite; it says nothing about accounts. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}•••@${domain}`
}

const notFound = () =>
  new MockError(404, 'PARTY_NOT_FOUND', 'This party has ended or you are not part of it.')

function findVisible(db: Db, partyId: string, userId: string): PartyRecord {
  const p = db.parties.find((x) => x.id === partyId)
  if (!p || !roleOf(p, userId)) throw notFound()
  return p
}

function requireHost(p: PartyRecord, userId: string) {
  if (roleOf(p, userId) !== 'host') {
    throw new MockError(403, 'PARTY_HOST_ONLY', 'Only the host can do that.')
  }
}

function requireOpen(p: PartyRecord) {
  const s = partyStatus(p, now())
  if (s === 'ended' || s === 'cancelled') {
    throw new MockError(409, 'PARTY_OVER', 'This party has already ended.')
  }
}

// ---- Seeding ------------------------------------------------------------------------------------

function record(
  over: Partial<PartyRecord> & Pick<PartyRecord, 'title_id' | 'host' | 'starts_at'>,
): PartyRecord {
  const title = findSummary(over.title_id)
  const code = generatePartyCode()
  return {
    id: newId('pty'),
    runtime_sec: (title?.runtime_min ?? 100) * 60,
    cancelled: false,
    ended_at: null,
    members: [],
    invites: [],
    invited_people: [],
    requests: [],
    locked: false,
    approve_code_joins: false,
    shared_control: false,
    code,
    code_hash: hashCode(code),
    playback: { position_sec: 0, playing: false, updated_at: over.starts_at },
    messages: [],
    reactions: {},
    simulated: false,
    removed: [],
    ...over,
  }
}

const member = (id: string, joinedAt: number): Member => ({
  ...personWho(id),
  joined_at: iso(joinedAt),
  muted: false,
})

function systemMessage(partyId: string, text: string, at: number): PartyMessage {
  return {
    id: newId('msg'),
    party_id: partyId,
    kind: 'system',
    author: null,
    text,
    reply_to: null,
    created_at: iso(at),
  }
}

function chat(partyId: string, author: Who, text: string, at: number): PartyMessage {
  return {
    id: newId('msg'),
    party_id: partyId,
    kind: 'chat',
    author: toPerson(author, FRIENDS),
    text,
    reply_to: null,
    created_at: iso(at),
  }
}

/** Every preview account starts with friends, a few parties and notifications, relative to now. */
function seedFor(db: Db, userId: string) {
  const u = db.users[userId]
  if (!u) return
  u.seeded = true
  const t = now()
  const v = viewer()
  const self = (joinedAt: number): Member => ({
    id: userId,
    name: v?.profile?.name ?? v?.user.display_name ?? 'You',
    avatar: v?.profile?.avatar ?? 'ember',
    kind: 'user',
    joined_at: iso(joinedAt),
    muted: false,
  })
  const invite = (from: string, at: number): Invite => ({
    user_id: userId,
    status: 'pending',
    from,
    created_at: iso(at),
  })

  // An invite that starts soon (Home's invite banner).
  const soon = record({
    title_id: 'owambe-season',
    host: personWho('per_amaka'),
    starts_at: iso(t + 25 * MIN),
    members: [member('per_sofia', t - HOUR)],
    invites: [invite('per_amaka', t - 2 * HOUR)],
    simulated: true,
  })
  // A live party the user already joined (Live now).
  const liveStart = t - 12 * MIN
  const live = record({
    title_id: 'danfo-diaries',
    host: personWho('per_tunde'),
    starts_at: iso(liveStart),
    members: [member('per_kofi', liveStart), member('per_priya', liveStart + MIN)],
    invites: [{ ...invite('per_tunde', t - DAY), status: 'accepted' }],
    simulated: true,
    reactions: { '😂': 14, '🔥': 9, '😱': 3 },
  })
  live.members.push(self(liveStart))
  live.messages = [
    systemMessage(live.id, 'Tunde started the party.', liveStart),
    chat(live.id, personWho('per_kofi'), 'Made it! Snacks ready.', liveStart + 40_000),
    chat(
      live.id,
      personWho('per_priya'),
      'The opening song is stuck in my head already',
      liveStart + 5 * MIN,
    ),
    chat(live.id, personWho('per_tunde'), 'Wait for the bus scene 😂', liveStart + 9 * MIN),
  ]
  // An invite for tomorrow evening (Invites, with Remind me).
  const tomorrow = new Date(t + DAY)
  tomorrow.setHours(20, 30, 0, 0)
  const later = record({
    title_id: 'rain-on-euljiro',
    host: personWho('per_jiwoo'),
    starts_at: iso(tomorrow.getTime()),
    invites: [invite('per_jiwoo', t - 3 * HOUR)],
    simulated: true,
  })
  // An accepted party in two days (Upcoming).
  const inTwo = new Date(t + 2 * DAY)
  inTwo.setHours(19, 0, 0, 0)
  const upcoming = record({
    title_id: 'kitsune-academy',
    host: personWho('per_kofi'),
    starts_at: iso(inTwo.getTime()),
    members: [member('per_mei', t - DAY)],
    invites: [{ ...invite('per_kofi', t - DAY), status: 'accepted' }],
    simulated: true,
  })
  upcoming.members.push(self(t - DAY))
  // Last night's party (Past, with a recap).
  const lastNight = new Date(t - DAY)
  lastNight.setHours(20, 0, 0, 0)
  const past = record({
    title_id: 'okada-kings',
    host: personWho('per_priya'),
    starts_at: iso(lastNight.getTime()),
    ended_at: iso(lastNight.getTime() + 2 * HOUR),
    members: [member('per_amaka', lastNight.getTime()), member('per_hassan', lastNight.getTime())],
    invites: [{ ...invite('per_priya', t - 2 * DAY), status: 'accepted' }],
    simulated: true,
    reactions: { '🔥': 41, '😱': 22, '👏': 17, '😂': 8 },
  })
  past.members.push(self(lastNight.getTime()))
  past.messages = [
    chat(
      past.id,
      personWho('per_amaka'),
      'That rooftop chase!! 🔥',
      lastNight.getTime() + 50 * MIN,
    ),
    chat(
      past.id,
      personWho('per_hassan'),
      'Best soundtrack this year',
      lastNight.getTime() + 70 * MIN,
    ),
    chat(past.id, personWho('per_priya'), 'Same time next week?', lastNight.getTime() + 115 * MIN),
  ]
  // A Party request: Luca isn't someone this account follows (D-083).
  const request = record({
    title_id: 'seoul-night-shift',
    host: personWho('per_luca'),
    starts_at: iso(t + 3 * HOUR),
    invites: [{ ...invite('per_luca', t - 40 * MIN), request: true }],
    simulated: true,
  })
  db.parties.push(soon, live, later, upcoming, past, request)

  const note = (
    kind: NotificationKind,
    title: string,
    body: string,
    href: string,
    at: number,
    partyId: string | null = null,
  ): NotificationRecord => ({
    id: newId('ntf'),
    kind,
    title,
    body,
    href,
    created_at: iso(at),
    read: false,
    party_id: partyId,
    key: `${kind}:${partyId ?? title}`,
  })
  u.notifications.push(
    note(
      'party_invite',
      'Amaka invited you to a watch party',
      'Owambe Season · starts in 25 minutes',
      `/parties/${soon.id}`,
      t - 2 * HOUR,
      soon.id,
    ),
    note(
      'party_invite',
      'Ji-woo invited you to a watch party',
      'Rain on Euljiro · tomorrow evening',
      `/parties/${later.id}`,
      t - 3 * HOUR,
      later.id,
    ),
    note(
      'party_request',
      'Party request from Luca',
      'Seoul Night Shift · in 3 hours',
      `/parties?invite=${request.id}`,
      t - 40 * MIN,
      request.id,
    ),
    note(
      'mention',
      'Tunde mentioned you',
      `“@${self(t).name} wait for the bus scene 😂” in Danfo Diaries`,
      `/parties/${live.id}`,
      t - 3 * MIN,
      live.id,
    ),
    note(
      'new_episode',
      'New episode: Seoul Night Shift',
      'Season 1, Episode 6 is out now.',
      '/title/seoul-night-shift',
      t - 5 * HOUR,
    ),
  )
}

// ---- Derived notifications ----------------------------------------------------------------------

const CATEGORY: Record<NotificationKind, NotificationCategory> = {
  party_invite: 'party_invites',
  party_request: 'party_invites',
  party_reminder: 'party_reminders',
  party_live: 'party_reminders',
  party_cancelled: 'party_invites',
  new_episode: 'new_episodes',
  mention: 'replies_mentions',
  reply: 'replies_mentions',
  request_arrived: 'requests',
  producer_approved: 'studio',
  producer_declined: 'studio',
  group_posts: 'groups',
}

/** Reminders 10 minutes before, and "Party is live", made once when their moment comes. */
function deriveNotifications(db: Db, userId: string, u: UserSocial) {
  const t = now()
  const has = (key: string) => u.notifications.some((n) => n.key === key)
  for (const p of db.parties) {
    const role = roleOf(p, userId)
    if (role !== 'member' && role !== 'host' && !(role === 'invited' && u.reminders.includes(p.id)))
      continue
    const title = findSummary(p.title_id)?.title ?? 'Your party'
    const start = Date.parse(p.starts_at)
    const status = partyStatus(p, t)
    const wantsReminder = role !== 'host' && (u.reminders.includes(p.id) || role === 'member')
    if (wantsReminder && status === 'scheduled' && t >= start - 10 * MIN) {
      const key = `party_reminder:${p.id}`
      if (!has(key)) {
        u.notifications.push({
          id: newId('ntf'),
          kind: 'party_reminder',
          title: `${title} starts in 10 minutes`,
          body: `${p.host.name}’s watch party`,
          href: `/parties/${p.id}`,
          created_at: iso(start - 10 * MIN),
          read: false,
          party_id: p.id,
          key,
        })
      }
    }
    if (status === 'live' && role === 'member' && t - start < 2 * HOUR) {
      const key = `party_live:${p.id}`
      if (!has(key)) {
        u.notifications.push({
          id: newId('ntf'),
          kind: 'party_live',
          title: 'Party is live',
          body: `${title} with ${p.host.name}`,
          href: `/parties/${p.id}`,
          created_at: iso(start),
          read: false,
          party_id: p.id,
          key,
        })
      }
    }
  }
}

function notificationView(db: Db, userId: string, n: NotificationRecord): AppNotification {
  let actionable = false
  if ((n.kind === 'party_invite' || n.kind === 'party_request') && n.party_id) {
    const p = db.parties.find((x) => x.id === n.party_id)
    actionable =
      !!p &&
      roleOf(p, userId) === 'invited' &&
      ['scheduled', 'live'].includes(partyStatus(p, now()))
  }
  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    href: n.href,
    created_at: n.created_at,
    read: n.read,
    party_id: n.party_id,
    actionable,
    count: n.count ?? 1,
  }
}

/** A notice from another mock module (film arrivals, D-092): once per key. */
export function addNotification(
  userId: string,
  n: { kind: NotificationKind; key: string; title: string; body: string; href: string },
): void {
  change((db) => {
    const u = userSocial(db, userId)
    if (u.notifications.some((x) => x.key === n.key)) return
    u.notifications.push({
      id: newId('ntf'),
      ...n,
      created_at: iso(now()),
      read: false,
      party_id: null,
    })
  })
}

export function listNotifications(): { items: AppNotification[]; unread: number } {
  const { who } = me()
  return change((db) => {
    const u = userSocial(db, who.id)
    deriveNotifications(db, who.id, u)
    const prefs = settingsOf(who.id).notifications
    const items = u.notifications
      .filter((n) => prefs[CATEGORY[n.kind]].in_app)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 100)
      .map((n) => notificationView(db, who.id, n))
    const unread = u.notifications.filter((n) => !n.read && prefs[CATEGORY[n.kind]].in_app)
    return { items, unread: unread.length }
  })
}

export function unreadNotifications(): { unread: number } {
  return { unread: listNotifications().unread }
}

/** A group post tells the other members, one counted notice per group (D-146). */
export function notifyGroupPost(
  memberIds: string[],
  group: { id: string; name: string },
  author: { id: string; name: string },
  preview: string,
) {
  const key = `group_posts:${group.id}`
  change((db) => groupPostNotices(db, key, memberIds, group, author, preview))
}

function groupPostNotices(
  db: Db,
  key: string,
  memberIds: string[],
  group: { id: string; name: string },
  author: { id: string; name: string },
  preview: string,
) {
  for (const userId of memberIds) {
    if (userId === author.id) continue
    const u = userSocial(db, userId)
    const found = u.notifications.find((n) => n.key === key)
    const count = found && !found.read ? (found.count ?? 1) + 1 : 1
    const title = `${count} new post${count === 1 ? '' : 's'} in ${group.name}`
    const body = `${author.name}: ${preview}`.slice(0, 200)
    if (found) {
      Object.assign(found, { count, title, body, read: false, created_at: iso(now()) })
    } else {
      u.notifications.push({
        id: newId('ntf'),
        kind: 'group_posts',
        key,
        title,
        body,
        href: `/groups/${group.id}`,
        party_id: null,
        read: false,
        created_at: iso(now()),
        count,
      })
    }
  }
}

/** Opening a group reads its posts notice. */
export function readGroupNotice(userId: string, groupId: string) {
  change((db) => {
    for (const n of userSocial(db, userId).notifications) {
      if (n.key === `group_posts:${groupId}`) n.read = true
    }
  })
}

export function markNotificationsRead(body: { ids?: unknown }): void {
  const { who } = me()
  const ids = Array.isArray(body.ids)
    ? body.ids.filter((x): x is string => typeof x === 'string')
    : null
  change((db) => {
    for (const n of userSocial(db, who.id).notifications) {
      if (!ids || ids.includes(n.id)) n.read = true
    }
  })
}

function notify(db: Db, userId: string, n: Omit<NotificationRecord, 'id' | 'read' | 'created_at'>) {
  const u = userSocial(db, userId)
  if (u.notifications.some((x) => x.key === n.key)) return
  u.notifications.push({ ...n, id: newId('ntf'), read: false, created_at: iso(now()) })
}

// ---- People -------------------------------------------------------------------------------------

export function listPeople(): Person[] {
  const { who } = me()
  return change((db) => {
    const u = userSocial(db, who.id)
    return PEOPLE.map((p) => toPerson({ ...p, kind: 'person' }, u.following))
  })
}

export function setFollowing(personId: string, follow: boolean): Person {
  const { who } = me()
  const p = personWho(personId)
  return change((db) => {
    const u = userSocial(db, who.id)
    u.following = u.following.filter((x) => x !== personId)
    if (follow) u.following.push(personId)
    return toPerson(p, u.following)
  })
}

// ---- Parties: lists -----------------------------------------------------------------------------

export type PartyTab = 'invites' | 'live' | 'upcoming' | 'hosting' | 'past'

export function listParties(tab: string): Party[] {
  const { who, profileAgeOk } = me()
  if (!['invites', 'live', 'upcoming', 'hosting', 'past'].includes(tab)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Unknown tab.')
  }
  return change((db) => {
    const u = userSocial(db, who.id)
    const t = now()
    // Turning Party requests off (or taking invites from nobody) hides the waiting ones too.
    const privacy = settingsOf(who.id).privacy
    const showRequests = privacy.party_requests && privacy.who_can_invite !== 'nobody'
    const out: Party[] = []
    for (const p of db.parties) {
      const role = roleOf(p, who.id)
      if (!role) continue
      const s = partyStatus(p, t)
      const keep =
        tab === 'invites'
          ? role === 'invited' &&
            (s === 'scheduled' || s === 'live') &&
            !blockedBy(who.id, p.host.id)
          : tab === 'live'
            ? s === 'live' && role !== 'pending'
            : tab === 'upcoming'
              ? s === 'scheduled' && (role === 'member' || role === 'host')
              : tab === 'hosting'
                ? role === 'host' && (s === 'scheduled' || s === 'live')
                : s === 'ended' && (role === 'member' || role === 'host')
      if (!keep) continue
      const shown = view(p, who.id, u, profileAgeOk)
      if (!shown.request || showRequests) out.push(shown)
    }
    out.sort((a, b) =>
      tab === 'past'
        ? b.starts_at.localeCompare(a.starts_at)
        : a.starts_at.localeCompare(b.starts_at),
    )
    return out
  })
}

export function getParty(partyId: string): Party {
  const { who, profileAgeOk } = me()
  return change((db) =>
    view(findVisible(db, partyId, who.id), who.id, userSocial(db, who.id), profileAgeOk),
  )
}

// ---- Parties: hosting ---------------------------------------------------------------------------

function inviteList(raw: unknown, u: UserSocial): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Invite a list of people.')
  }
  const ids = [...new Set(raw as string[])]
  if (ids.length > MAX_INVITEES) {
    throw new MockError(422, 'VALIDATION_ERROR', `Invite up to ${MAX_INVITEES} people.`)
  }
  for (const id of ids) {
    personWho(id)
    if (!u.following.includes(id)) {
      throw new MockError(
        403,
        'INVITE_NOT_ALLOWED',
        'You can invite people you’ve watched with, or invite by email.',
      )
    }
  }
  return ids
}

/** Email invites: checked for shape only, and shown masked; nobody learns who has an account. */
function emailList(raw: unknown): string[] {
  if (raw === undefined) return []
  if (
    !Array.isArray(raw) ||
    raw.some((x) => typeof x !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))
  ) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Enter valid email addresses.')
  }
  const list = [...new Set((raw as string[]).map((e) => e.trim().toLowerCase()))]
  if (list.length > MAX_EMAILS) {
    throw new MockError(422, 'VALIDATION_ERROR', `Invite up to ${MAX_EMAILS} email addresses.`)
  }
  return list.map(maskEmail)
}

/** People the viewer has been in a party with: the people they can invite by name. */
export function listPartyPeople(): Person[] {
  const { who } = me()
  return change((db) => {
    const u = userSocial(db, who.id)
    const seen = new Set<string>()
    for (const p of db.parties) {
      if (!roleOf(p, who.id)) continue
      for (const w of [p.host, ...p.members]) if (w.kind === 'person') seen.add(w.id)
    }
    for (const id of u.following) seen.add(id)
    return [...seen].map((id) => toPerson(personWho(id), u.following))
  })
}

/** Blocks live in the community mock: an invite from someone you blocked never reaches you. */
let blockedBy: (userId: string, personId: string) => boolean = () => false
/** The circle filters (blocked words) check party chat too (registered by the circles mock). */
let messageRefused: (text: string) => boolean = () => false
export function registerMessageFilter(fn: typeof messageRefused) {
  messageRefused = fn
}

/** A moderator's posting pause covers party chat too (registered by the circles mock, D-084). */
let pausedUntil: (userId: string) => string | null = () => null
export function registerPostingPause(fn: typeof pausedUntil) {
  pausedUntil = fn
}

/** Blocking a chat author adds them to the shared block list (registered by the community mock). */
let blockPerson: (userId: string, personId: string) => void = () => undefined
export function registerBlocker(fn: typeof blockPerson) {
  blockPerson = fn
}

export function registerBlockCheck(fn: typeof blockedBy) {
  blockedBy = fn
}

/** Groups tell parties who their seed members are (registered by the community mock). */
let groupInvitees: (groupId: string, userId: string) => string[] | null = () => null
export function registerGroupInvitees(fn: typeof groupInvitees) {
  groupInvitees = fn
}

export function createParty(body: Record<string, unknown>): Party {
  const { who, profileAgeOk } = me()
  const title = typeof body.title_id === 'string' ? findSummary(body.title_id) : null
  if (!title) throw new MockError(422, 'VALIDATION_ERROR', 'Choose a title.')
  if (kidsProfile()) {
    throw new MockError(
      403,
      'PARTY_KIDS_CANNOT_HOST',
      'Kids profiles can join parties, not host them.',
    )
  }
  if (!profileAgeOk(title.age_rating)) {
    throw new MockError(403, 'AGE_RESTRICTED', 'This title is not available on this profile.')
  }
  const t = now()
  let start = t
  if (body.starts_at !== null && body.starts_at !== undefined) {
    const s = typeof body.starts_at === 'string' ? Date.parse(body.starts_at) : Number.NaN
    if (!Number.isFinite(s) || s < t - 5 * MIN || s > t + 30 * DAY) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Pick a start time in the next 30 days.')
    }
    start = Math.max(s, t)
  }
  return change((db) => {
    const u = userSocial(db, who.id)
    const people = inviteList(body.people, u)
    const emails = emailList(body.emails)
    // A group's watch party invites its members; they still accept the invite or use the code.
    if (typeof body.group_id === 'string') {
      const members = groupInvitees(body.group_id, who.id)
      if (!members) throw new MockError(404, 'GROUP_NOT_FOUND', 'That group was not found.')
      for (const id of members) if (!people.includes(id)) people.push(id)
    }
    const p = record({
      title_id: title.id,
      host: who,
      starts_at: iso(start),
      invited_people: people,
      invited_emails: emails,
      household: body.household === true,
      playback: { position_sec: 0, playing: false, updated_at: iso(start) },
    })
    p.messages.push(systemMessage(p.id, `${who.name} created the party.`, t))
    db.parties.push(p)
    return view(p, who.id, u, profileAgeOk)
  })
}

export function updateParty(partyId: string, body: Record<string, unknown>): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    requireOpen(p)
    for (const key of ['locked', 'approve_code_joins', 'shared_control'] as const) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'boolean')
          throw new MockError(422, 'VALIDATION_ERROR', `${key} must be true or false.`)
        p[key] = body[key]
      }
    }
    if (body.starts_at !== undefined) {
      if (partyStatus(p, now()) !== 'scheduled') {
        throw new MockError(409, 'PARTY_STARTED', 'The party has started; its time cannot change.')
      }
      const s = typeof body.starts_at === 'string' ? Date.parse(body.starts_at) : Number.NaN
      if (!Number.isFinite(s) || s < now() - MIN || s > now() + 30 * DAY) {
        throw new MockError(422, 'VALIDATION_ERROR', 'Pick a start time in the next 30 days.')
      }
      p.starts_at = iso(Math.max(s, now()))
      p.playback = { position_sec: 0, playing: false, updated_at: p.starts_at }
      p.messages.push(systemMessage(p.id, 'The host changed the start time.', now()))
    }
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

export function invitePeople(partyId: string, body: Record<string, unknown>): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    requireOpen(p)
    const u = userSocial(db, who.id)
    const ids = inviteList(body.people, u)
    p.invited_people = [...new Set([...p.invited_people, ...ids])].filter(
      (id) => !p.members.some((m) => m.id === id),
    )
    p.invited_emails = [...new Set([...(p.invited_emails ?? []), ...emailList(body.emails)])]
    if (body.household === true) p.household = true
    if (p.invited_people.length > MAX_INVITEES) {
      throw new MockError(422, 'VALIDATION_ERROR', `Invite up to ${MAX_INVITEES} people.`)
    }
    return view(p, who.id, u, profileAgeOk)
  })
}

export function regenerateCode(partyId: string): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    requireOpen(p)
    const code = generatePartyCode()
    p.code = code
    p.code_hash = hashCode(code)
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

export function transferHost(partyId: string, body: Record<string, unknown>): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    requireOpen(p)
    const next = p.members.find((m) => m.id === body.member_id)
    if (!next) throw new MockError(422, 'VALIDATION_ERROR', 'Choose someone in the party.')
    p.members = p.members.filter((m) => m.id !== next.id)
    p.members.push({ ...p.host, joined_at: iso(now()), muted: false })
    p.host = { id: next.id, name: next.name, avatar: next.avatar, kind: next.kind }
    // A seed person who becomes host keeps the playback going where it is.
    if (next.kind === 'person') {
      p.playback = { ...p.playback, updated_at: iso(now()) }
    }
    p.messages.push(systemMessage(p.id, `${next.name} is the host now.`, now()))
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

function endOrCancel(partyId: string, kind: 'cancel' | 'end'): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    const status = partyStatus(p, now())
    if (kind === 'cancel' && status !== 'scheduled') {
      throw new MockError(
        409,
        'PARTY_STARTED',
        'A party that has started can be ended, not cancelled.',
      )
    }
    if (kind === 'end' && status !== 'live') {
      throw new MockError(409, 'PARTY_NOT_LIVE', 'Only a live party can be ended.')
    }
    if (kind === 'cancel') p.cancelled = true
    else p.ended_at = iso(now())
    // The code stops working, and pending invites lapse with the party.
    p.code_hash = hashCode(generatePartyCode())
    const title = findSummary(p.title_id)?.title ?? 'A party'
    for (const m of p.members) {
      if (m.kind === 'user' && kind === 'cancel') {
        notify(db, m.id, {
          kind: 'party_cancelled',
          title: `${who.name} cancelled the watch party`,
          body: title,
          href: '/parties',
          party_id: p.id,
          key: `party_cancelled:${p.id}`,
        })
      }
    }
    p.messages.push(
      systemMessage(
        p.id,
        kind === 'cancel' ? 'The party was cancelled.' : 'The host ended the party.',
        now(),
      ),
    )
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}
export const cancelParty = (id: string) => endOrCancel(id, 'cancel')
export const endParty = (id: string) => endOrCancel(id, 'end')

export function removeMember(partyId: string, memberId: string): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    const m = p.members.find((x) => x.id === memberId)
    if (!m) throw new MockError(404, 'MEMBER_NOT_FOUND', 'That person is not in the party.')
    p.members = p.members.filter((x) => x.id !== memberId)
    p.removed.push(memberId)
    p.invites = p.invites.filter((i) => i.user_id !== memberId)
    p.messages.push(systemMessage(p.id, `The host removed ${m.name}.`, now()))
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

export function setMemberMuted(
  partyId: string,
  memberId: string,
  body: Record<string, unknown>,
): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    const m = p.members.find((x) => x.id === memberId)
    if (!m) throw new MockError(404, 'MEMBER_NOT_FOUND', 'That person is not in the party.')
    m.muted = body.muted === true
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

export function answerRequest(partyId: string, userId: string, approve: boolean): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    const r = p.requests.find((x) => x.id === userId)
    if (!r) throw new MockError(404, 'REQUEST_NOT_FOUND', 'That request is no longer waiting.')
    p.requests = p.requests.filter((x) => x.id !== userId)
    if (approve) {
      p.members.push({ ...r, joined_at: iso(now()), muted: false })
      p.messages.push(systemMessage(p.id, `${r.name} joined with the code.`, now()))
    }
    return view(p, who.id, userSocial(db, who.id), profileAgeOk)
  })
}

/** "Watch again together": a new party for the same title, inviting the people who came. */
export function watchAgain(partyId: string): Party {
  const { who } = me()
  const source = (() => {
    const db = load()
    const p = findVisible(db, partyId, who.id)
    if (partyStatus(p, now()) !== 'ended') {
      throw new MockError(409, 'PARTY_NOT_ENDED', 'Watch again once this party has ended.')
    }
    return p
  })()
  const people = [source.host, ...source.members]
    .filter((w) => w.kind === 'person')
    .map((w) => w.id)
  const u = change((db) => userSocial(db, who.id))
  return createParty({
    title_id: source.title_id,
    starts_at: null,
    invite: people.filter((id) => u.following.includes(id)),
  })
}

// ---- Parties: guests of a party -----------------------------------------------------------------

export function acceptInvite(partyId: string): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    const inv = p.invites.find((i) => i.user_id === who.id && i.status === 'pending')
    if (!inv) throw new MockError(409, 'INVITE_CLOSED', 'This invite is no longer open.')
    requireOpen(p)
    if (p.locked) throw new MockError(403, 'PARTY_LOCKED', 'The host has locked this party.')
    requireRoom(p)
    const title = findSummary(p.title_id)
    if (title && !profileAgeOk(title.age_rating)) {
      throw new MockError(403, 'AGE_RESTRICTED', 'This title is not available on this profile.')
    }
    const u = userSocial(db, who.id)
    inv.status = 'accepted'
    p.members.push({ ...who, joined_at: iso(now()), muted: false })
    if (!u.reminders.includes(p.id)) u.reminders.push(p.id)
    p.messages.push(systemMessage(p.id, `${who.name} accepted the invite.`, now()))
    for (const n of u.notifications)
      if (n.party_id === p.id && (n.kind === 'party_invite' || n.kind === 'party_request'))
        n.read = true
    return view(p, who.id, u, profileAgeOk)
  })
}

/** Declining hides the party from this viewer. */
export function declineInvite(partyId: string): void {
  const { who } = me()
  change((db) => {
    const p = findVisible(db, partyId, who.id)
    const inv = p.invites.find((i) => i.user_id === who.id && i.status === 'pending')
    if (!inv) throw new MockError(409, 'INVITE_CLOSED', 'This invite is no longer open.')
    inv.status = 'declined'
    const u = userSocial(db, who.id)
    u.reminders = u.reminders.filter((x) => x !== p.id)
    for (const n of u.notifications)
      if (n.party_id === p.id && (n.kind === 'party_invite' || n.kind === 'party_request'))
        n.read = true
  })
}

export function setReminder(partyId: string, body: Record<string, unknown>): Party {
  const { who, profileAgeOk } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    const u = userSocial(db, who.id)
    u.reminders = u.reminders.filter((x) => x !== p.id)
    if (body.on !== false) u.reminders.push(p.id)
    return view(p, who.id, u, profileAgeOk)
  })
}

export function leaveParty(partyId: string): void {
  const { who } = me()
  change((db) => {
    const p = findVisible(db, partyId, who.id)
    if (roleOf(p, who.id) === 'host') {
      // The longest-present member hosts next; with nobody left the party ends.
      const [next] = [...p.members].sort(
        (a, b) => Date.parse(a.joined_at) - Date.parse(b.joined_at),
      )
      p.messages.push(systemMessage(p.id, `${who.name} left.`, now()))
      if (!next) {
        p.ended_at = iso(now())
        p.code_hash = hashCode(generatePartyCode())
        return
      }
      p.members = p.members.filter((m) => m.id !== next.id)
      p.host = { id: next.id, name: next.name, avatar: next.avatar, kind: next.kind }
      if (next.kind === 'person')
        p.playback = { ...currentPlayback(p, now()), updated_at: iso(now()) }
      p.messages.push(systemMessage(p.id, `${next.name} is the host now.`, now()))
      return
    }
    p.members = p.members.filter((m) => m.id !== who.id)
    p.requests = p.requests.filter((r) => r.id !== who.id)
    p.invites = p.invites.filter((i) => i.user_id !== who.id)
    p.messages.push(systemMessage(p.id, `${who.name} left.`, now()))
  })
}

/** Join by code: rate-limited per account, the same answer for every kind of bad code. */
export function joinWithCode(
  body: Record<string, unknown>,
  idempotencyKey: string | null,
): { party: Party; status: 'joined' | 'pending' } {
  const { who, profileAgeOk } = me()
  if (!idempotencyKey) {
    throw new MockError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header.')
  }
  // Failures are saved before the error goes back, so the limit holds across tries.
  const outcome = change(
    (db): { ok: { party: Party; status: 'joined' | 'pending' } } | { error: MockError } => {
      const u = userSocial(db, who.id)
      const t = now()
      u.code_failures = u.code_failures.filter((x) => t - x < CODE_WINDOW_MS)
      if (u.code_failures.length >= CODE_FAILURES) {
        const wait = Math.ceil((CODE_WINDOW_MS - (t - (u.code_failures[0] ?? t))) / MIN)
        return {
          error: new MockError(
            429,
            'PARTY_CODE_LOCKED',
            `Too many tries. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`,
          ),
        }
      }
      const check = checkPartyCode(typeof body.code === 'string' ? body.code : '')
      const invalid = () => {
        u.code_failures.push(t)
        return new MockError(404, 'PARTY_CODE_INVALID', 'Code not valid or expired.')
      }
      if (!check.ok) return { error: invalid() }
      const hash = hashCode(check.code)
      const p = db.parties.find((x) => x.code_hash === hash)
      const status = p ? partyStatus(p, t) : null
      if (!p || status === 'ended' || status === 'cancelled' || p.removed.includes(who.id)) {
        return { error: invalid() }
      }
      const role = roleOf(p, who.id)
      if (role === 'host' || role === 'member')
        return { ok: { party: view(p, who.id, u, profileAgeOk), status: 'joined' as const } }
      if (role === 'pending')
        return { ok: { party: view(p, who.id, u, profileAgeOk), status: 'pending' as const } }
      if (p.locked)
        return { error: new MockError(403, 'PARTY_LOCKED', 'The host has locked this party.') }
      const title = findSummary(p.title_id)
      if (title && !profileAgeOk(title.age_rating)) {
        return {
          error: new MockError(
            403,
            'AGE_RESTRICTED',
            'This title is not available on this profile.',
          ),
        }
      }
      if (1 + p.members.length >= MAX_MEMBERS) {
        return { error: new MockError(409, 'PARTY_FULL', 'This party is full.') }
      }
      if (kidsProfile()) {
        return {
          error: new MockError(
            403,
            'PARTY_KIDS_INVITE_ONLY',
            'Kids profiles join parties from their own household’s invites.',
          ),
        }
      }
      u.code_failures = []
      if (p.approve_code_joins) {
        p.requests.push(who)
        return { ok: { party: view(p, who.id, u, profileAgeOk), status: 'pending' as const } }
      }
      p.members.push({ ...who, joined_at: iso(t), muted: false })
      p.invites = p.invites.map((i) =>
        i.user_id === who.id ? { ...i, status: 'accepted' as const } : i,
      )
      p.messages.push(systemMessage(p.id, `${who.name} joined with the code.`, t))
      return { ok: { party: view(p, who.id, u, profileAgeOk), status: 'joined' as const } }
    },
  )
  if ('error' in outcome) throw outcome.error
  return outcome.ok
}

function requireRoom(p: PartyRecord) {
  if (1 + p.members.length >= MAX_MEMBERS) {
    throw new MockError(409, 'PARTY_FULL', 'This party is full.')
  }
}

// ---- The call (D-081): tickets, camera slots, host mute ---------------------------------------

/** Who holds a camera slot, per party (kept in memory: a reload starts with cameras off). */
const cameras = new Map<string, Set<string>>()

export function callToken(partyId: string) {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    if (kidsProfile()) {
      throw new MockError(403, 'CALL_NOT_FOR_KIDS', 'Calls are not available on kids profiles.')
    }
    return {
      url: 'mock://call',
      token: `mock.${p.id}.${who.id}`,
      room: `party-${p.id}`,
      identity: who.id,
      can_video: cameras.get(p.id)?.has(who.id) ?? false,
      expires_at: iso(now() + CALL_TOKEN_MS),
    }
  })
}

export function setCamera(partyId: string, body: Record<string, unknown>): { on: boolean } {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    if (kidsProfile()) {
      throw new MockError(403, 'CALL_NOT_FOR_KIDS', 'Calls are not available on kids profiles.')
    }
    const held = cameras.get(p.id) ?? new Set<string>()
    cameras.set(p.id, held)
    if (body.on !== true) {
      held.delete(who.id)
      return { on: false }
    }
    if (!held.has(who.id) && held.size >= VIDEO_SLOTS) {
      throw new MockError(409, 'CALL_VIDEO_FULL', 'All camera spots are taken. Voice still works.')
    }
    held.add(who.id)
    return { on: true }
  })
}

export function callMute(partyId: string, body: Record<string, unknown>): { muted: number } {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    if (!p.members.some((m) => m.id === body.member_id)) {
      throw new MockError(404, 'MEMBER_NOT_FOUND', 'That person is not in the party.')
    }
    return { muted: 1 }
  })
}

export function callMuteAll(partyId: string): { muted: number } {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireHost(p, who.id)
    return { muted: p.members.length }
  })
}

// ---- Room: playback, chat, reactions ------------------------------------------------------------

function requireInRoom(p: PartyRecord, userId: string) {
  const role = roleOf(p, userId)
  if (role !== 'host' && role !== 'member') {
    throw new MockError(403, 'PARTY_NOT_JOINED', 'Accept the invite to join the room.')
  }
}

export function setPlayback(partyId: string, body: Record<string, unknown>): PartyPlayback {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    requireOpen(p)
    const host = roleOf(p, who.id) === 'host'
    if (!host && !p.shared_control) {
      throw new MockError(403, 'PARTY_HOST_ONLY', 'The host controls playback.')
    }
    const pos = Number(body.position_sec)
    if (!Number.isFinite(pos) || pos < 0 || typeof body.playing !== 'boolean') {
      throw new MockError(422, 'VALIDATION_ERROR', 'Send a position and whether it is playing.')
    }
    p.simulated = false
    p.playback = { position_sec: pos, playing: body.playing, updated_at: iso(now()) }
    return p.playback
  })
}

export function listMessages(partyId: string): PartyMessage[] {
  const { who } = me()
  const db = load()
  const p = findVisible(db, partyId, who.id)
  requireInRoom(p, who.id)
  const hidden = new Set(p.hidden_messages ?? [])
  return p.messages
    .filter((m) => !hidden.has(m.id) && !(m.author && blockedBy(who.id, m.author.id)))
    .slice(-200)
    .map((m) => ({ ...m, mine: m.author?.id === who.id }))
}

const REPORT_HOLD = 2

function chatMessage(p: PartyRecord, messageId: string): PartyMessage {
  const m = p.messages.find((x) => x.id === messageId && x.kind === 'chat')
  if (!m || (p.hidden_messages ?? []).includes(messageId)) {
    throw new MockError(404, 'MESSAGE_NOT_FOUND', 'That message is gone.')
  }
  return m
}

export function deleteMessage(partyId: string, messageId: string): void {
  const { who } = me()
  change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    const m = chatMessage(p, messageId)
    if (m.author?.id !== who.id && roleOf(p, who.id) !== 'host') {
      throw new MockError(
        403,
        'PARTY_HOST_ONLY',
        'Only the host can remove other people’s messages.',
      )
    }
    p.hidden_messages = [...(p.hidden_messages ?? []), messageId]
  })
}

export function reportMessage(
  partyId: string,
  messageId: string,
  body: Record<string, unknown>,
): void {
  const { who } = me()
  if (!['spoiler', 'abuse', 'spam', 'other'].includes(String(body.reason))) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Pick a reason.')
  }
  change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    const m = chatMessage(p, messageId)
    if (m.author?.id === who.id) {
      throw new MockError(422, 'VALIDATION_ERROR', 'You can’t report your own message.')
    }
    const reports = (p.message_reports ??= {})
    const by = new Set(reports[messageId] ?? [])
    if (by.has(who.id)) return
    by.add(who.id)
    reports[messageId] = [...by]
    const details = (p.report_details ??= {})
    details[messageId] = [
      ...(details[messageId] ?? []),
      {
        reason: String(body.reason),
        note: typeof body.note === 'string' ? body.note.slice(0, 200) : '',
        resolved: false,
      },
    ]
    if (by.size >= REPORT_HOLD && (p.moderation ?? {})[messageId] !== 'held') {
      p.hidden_messages = [...(p.hidden_messages ?? []), messageId]
      ;(p.moderation ??= {})[messageId] = 'held'
    }
  })
}

// ---- Party chat in the Studio moderation queue (D-084) -----------------------------------------
// Only messages someone in the room reported; never the rest of the chat or who was there.

function queueItem(p: PartyRecord, m: PartyMessage): PartyQueueItem {
  const details = p.report_details?.[m.id] ?? []
  const counts = new Map<string, number>()
  for (const d of details) counts.set(d.reason, (counts.get(d.reason) ?? 0) + 1)
  return {
    id: m.id,
    party_id: p.id,
    title_name: findSummary(p.title_id)?.title ?? p.title_id,
    text: m.text,
    status: p.moderation?.[m.id] ?? 'visible',
    author_name: m.author?.name ?? '',
    author_ref: m.author ? `a_${m.author.id}` : '',
    reports: [...counts]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    notes: details
      .map((d) => d.note)
      .filter(Boolean)
      .slice(0, 5),
    created_at: m.created_at,
  }
}

function reported(db: Db): { p: PartyRecord; m: PartyMessage }[] {
  const out: { p: PartyRecord; m: PartyMessage }[] = []
  for (const p of db.parties) {
    for (const id of Object.keys(p.report_details ?? {})) {
      const m = p.messages.find((x) => x.id === id && x.kind === 'chat')
      if (m) out.push({ p, m })
    }
  }
  return out
}

export function partyModerationQueue(state: 'open' | 'held' | 'hidden'): {
  items: PartyQueueItem[]
} {
  const db = load()
  return {
    items: reported(db)
      .filter(({ p, m }) => {
        const status = p.moderation?.[m.id] ?? 'visible'
        if (state !== 'open') return status === state
        return status !== 'hidden' && (p.report_details?.[m.id] ?? []).some((d) => !d.resolved)
      })
      .map(({ p, m }) => queueItem(p, m))
      .sort((a, b) => b.reports.length - a.reports.length),
  }
}

export function moderatePartyMessage(messageId: string, body: Record<string, unknown>) {
  const action = body.action
  if (action !== 'hide' && action !== 'restore' && action !== 'dismiss') {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose hide, restore or dismiss.')
  }
  return change((db) => {
    const found = reported(db).find(({ m }) => m.id === messageId)
    if (!found) throw new MockError(404, 'MESSAGE_NOT_FOUND', 'That message was not found.')
    const { p, m } = found
    const was = p.moderation?.[m.id] ?? 'visible'
    ;(p.moderation ??= {})[m.id] = action === 'hide' ? 'hidden' : 'visible'
    p.hidden_messages = (p.hidden_messages ?? []).filter((x) => x !== m.id)
    if (action === 'hide') p.hidden_messages.push(m.id)
    else if (p.message_reports) delete p.message_reports[m.id]
    for (const d of p.report_details?.[m.id] ?? []) d.resolved = true
    return { item: queueItem(p, m), removed: action === 'hide' && was === 'visible' }
  })
}

/** Who wrote a reported party message, for a posting pause. */
export function partyMessageAuthor(messageId: string): { key: string; name: string } | null {
  const found = reported(load()).find(({ m }) => m.id === messageId)
  const author = found?.m.author
  if (!author) return null
  const seed = PEOPLE.some((x) => x.id === author.id)
  return { key: seed ? `seed:${author.id}` : author.id, name: author.name }
}

export function blockMessageAuthor(partyId: string, messageId: string): { blocked: string } {
  const { who } = me()
  const author = change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    const m = chatMessage(p, messageId)
    if (!m.author || m.author.id === who.id) {
      throw new MockError(422, 'VALIDATION_ERROR', 'You can’t block yourself.')
    }
    return m.author
  })
  blockPerson(who.id, author.id)
  return { blocked: author.name }
}

const lastPost = new Map<string, number>()

/** The food ordering check (D-133): only someone in the room may pin an order to the party. */
export function requirePartyRoom(partyId: string): void {
  const { who } = me()
  const db = load()
  const p = findVisible(db, partyId, who.id)
  requireInRoom(p, who.id)
  requireOpen(p)
}

/** "Ada ordered food 🍔": a system note in the party chat, with no address and no items. */
export function noteOrder(partyId: string, name: string): void {
  change((db) => {
    const p = db.parties.find((x) => x.id === partyId)
    if (p) p.messages.push(systemMessage(p.id, `${name} ordered food 🍔`, now()))
  })
}

export function postMessage(partyId: string, body: Record<string, unknown>): PartyMessage {
  const { who } = me()
  return change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    requireOpen(p)
    if (p.members.find((m) => m.id === who.id)?.muted) {
      throw new MockError(403, 'PARTY_MUTED', 'The host has muted you in this party.')
    }
    if (pausedUntil(who.id)) {
      throw new MockError(403, 'CHAT_PAUSED', 'A moderator has paused your posting for a while.')
    }
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text || text.length > MAX_MESSAGE) {
      throw new MockError(422, 'VALIDATION_ERROR', `Write up to ${MAX_MESSAGE} characters.`)
    }
    if (messageRefused(text)) {
      throw new MockError(422, 'COMMENT_FILTERED', 'That message breaks the community rules.')
    }
    const t = now()
    const last = lastPost.get(who.id) ?? 0
    if (t - last < SLOW_MODE_MS) {
      throw new MockError(
        429,
        'SLOW_MODE',
        'Slow down a little: one message every couple of seconds.',
      )
    }
    lastPost.set(who.id, t)
    const replyTo =
      typeof body.reply_to === 'string' ? p.messages.find((m) => m.id === body.reply_to) : undefined
    const message: PartyMessage = {
      id: newId('msg'),
      party_id: p.id,
      kind: 'chat',
      author: toPerson(who, []),
      text,
      reply_to: replyTo
        ? { id: replyTo.id, author: replyTo.author?.name ?? '', text: replyTo.text.slice(0, 80) }
        : null,
      created_at: iso(t),
    }
    p.messages.push(message)
    if (p.messages.length > 500) p.messages.splice(0, p.messages.length - 500)
    return message
  })
}

/** Messages and reactions from the seed people in a simulated party (mocks/realtime.ts). */
export function simulatedChat(
  partyId: string,
  authorId: string,
  text: string,
): PartyMessage | null {
  return change((db) => {
    const p = db.parties.find((x) => x.id === partyId)
    if (!p || partyStatus(p, now()) !== 'live') return null
    const author = [p.host, ...p.members].find((w) => w.id === authorId && w.kind === 'person')
    if (!author) return null
    const message = chat(p.id, author, text, now())
    p.messages.push(message)
    return message
  })
}

export function react(partyId: string, body: Record<string, unknown>): void {
  const { who } = me()
  const emoji = typeof body.emoji === 'string' ? body.emoji : ''
  if (!REACTIONS.includes(emoji as ReactionEmoji)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Pick one of the reactions.')
  }
  change((db) => {
    const p = findVisible(db, partyId, who.id)
    requireInRoom(p, who.id)
    p.reactions[emoji] = (p.reactions[emoji] ?? 0) + 1
  })
}

/** What the mock realtime layer needs to play a simulated party. */
export function simulationOf(partyId: string): {
  live: boolean
  simulated: boolean
  people: { id: string; name: string }[]
  playback: PartyPlayback
} | null {
  const p = load().parties.find((x) => x.id === partyId)
  if (!p) return null
  return {
    live: partyStatus(p, now()) === 'live',
    simulated: p.simulated,
    people: [p.host, ...p.members]
      .filter((w) => w.kind === 'person')
      .map((w) => ({ id: w.id, name: w.name })),
    playback: currentPlayback(p, now()),
  }
}

/** Live parties this user is in, for Home's "Live now" row and the invite banner. */
export function homeParties(): { live: Party[]; invite: Party | null } {
  const v = viewer()
  if (!v) return { live: [], invite: null }
  const live = listParties('live')
  // Home's banner is for invites from people you follow, never for Party requests.
  const invites = listParties('invites').filter(
    (p) => !p.request && (p.status === 'live' || Date.parse(p.starts_at) - now() < 2 * HOUR),
  )
  return { live, invite: invites[0] ?? null }
}

registerAccountData({
  exportFor: (userId) => {
    const db = load()
    const u = db.users[userId]
    return {
      watch_parties: db.parties
        .filter((p) => roleOf(p, userId) === 'host' || roleOf(p, userId) === 'member')
        .map((p) => ({
          id: p.id,
          title_id: p.title_id,
          role: roleOf(p, userId),
          starts_at: p.starts_at,
          your_messages: p.messages
            .filter((m) => m.author?.id === userId)
            .map((m) => ({ text: m.text, at: m.created_at })),
        })),
      notifications:
        u?.notifications.map((n) => ({
          kind: n.kind,
          title: n.title,
          body: n.body,
          created_at: n.created_at,
          read: n.read,
        })) ?? [],
      following: u?.following ?? [],
    }
  },
  remove: (userId) =>
    change((db) => {
      delete db.users[userId]
      db.parties = db.parties.filter((p) => !(p.host.kind === 'user' && p.host.id === userId))
      for (const p of db.parties) {
        p.members = p.members.filter((m) => m.id !== userId)
        p.invites = p.invites.filter((i) => i.user_id !== userId)
        p.requests = p.requests.filter((r) => r.id !== userId)
        for (const m of p.messages) {
          if (m.author?.id === userId) {
            m.author = null
            m.kind = 'system'
            m.text = 'Message from a deleted account.'
          }
        }
      }
    }),
})
