// Producer trust for the preview (P4, D-122 to D-127), with the API's rules: watermark codes
// issued for premiere sessions and protected titles, traced by admins only (every look-up
// logged), premiere blocks and suspensions, viewer reports and producer requests landing on one
// case per copy, staff-only status changes with dates, notice drafts marked for the lawyer, and
// YouTube suspects reviewed by hand. The sample cases, codes and accounts are invented; the
// preview has no YouTube key, so its search is off and "Run now" says so, as the API does.
import type {
  Appeal,
  AppealPage,
  AppealView,
  MonitorHit,
  MonitorStatus,
  PiracyPlatform,
  TakedownCase,
  TakedownDetail,
  TakedownEvent,
  TakedownNotice,
  TakedownPage,
  TakedownStatus,
  TitleProtection,
  TraceAccount,
  TraceResult,
} from '@/lib/api/types'

import { mockMail, registerAccountData, setSuspended, viewer } from './accounts'
import { allTitles, findTitle } from './catalogue'
import { MockError } from './errors'
import { isStaffAccount, requireStudioRole, studioAccess } from './studio'

const STORAGE_KEY = 'afterglow-mock-protection'
const DAY = 24 * 60 * 60 * 1000
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const STATUSES: TakedownStatus[] = [
  'new',
  'reviewing',
  'notice_sent',
  'removed',
  'rejected',
  'dismissed',
]
const CLOSED: TakedownStatus[] = ['removed', 'rejected', 'dismissed']
export const REVIEW_NOTE = 'DRAFT: to be reviewed by counsel before it is used. Not legal advice.'

interface StoredCode {
  code: string
  session_id: string
  user_id: string | null
  title_id: string
  reason: 'premiere' | 'producer'
  device: string
  issued_at: string
}
interface StoredAccount extends TraceAccount {
  password_note?: never
}
interface StoredCase extends TakedownCase {
  url_key: string
  events: TakedownEvent[]
  reporters: string[]
  owner: string | null
}
interface StoredAppeal extends Omit<Appeal, 'still_suspended' | 'still_blocked'> {
  token: string
  expires_at: string
}
interface Stored {
  seeded: boolean
  appeals: StoredAppeal[]
  codes: StoredCode[]
  accounts: StoredAccount[]
  protected: Record<string, string>
  cases: StoredCase[]
  hits: MonitorHit[]
  audit: { action: string; target: string; at: string }[]
}

let memory: Stored | null = null
const empty = (): Stored => ({
  seeded: false,
  appeals: [],
  codes: [],
  accounts: [],
  protected: {},
  cases: [],
  hits: [],
  audit: [],
})

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const iso = (ms: number) => new Date(ms).toISOString()
const uuid = () => crypto.randomUUID()
const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ALPHABET[b % ALPHABET.length]).join(
    '',
  )
const show = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

function seed(db: Stored) {
  const titles = allTitles()
  const now = Date.now()
  const sample: StoredAccount = {
    id: 'usr_sample_tunde',
    email: 'tunde.sample@example.com',
    display_name: 'Tunde (sample)',
    created_at: iso(now - 200 * DAY),
    suspended_at: null,
    suspended_reason: null,
    premiere_blocked: false,
    watermarked_sessions: 3,
  }
  db.accounts.push(sample)
  if (titles[0]) {
    db.codes.push({
      code: 'QX7MRK42',
      session_id: 'ps_sample0001',
      user_id: sample.id,
      title_id: titles[0].id,
      reason: 'premiere',
      device: 'Chrome on Android',
      issued_at: iso(now - 2 * DAY),
    })
  }
  const add = (
    i: number,
    url: string,
    source: StoredCase['source'],
    status: TakedownStatus,
    ago: number,
  ) => {
    const t = titles[i]
    if (!t) return
    const at = iso(now - ago * DAY)
    const c: StoredCase = {
      id: uuid(),
      title_id: t.id,
      title: t.title,
      platform: platformOf(url),
      url,
      url_key: keyOf(url),
      status,
      source,
      reports: source === 'viewer' ? 2 : 0,
      created_at: at,
      updated_at: at,
      notice_sent_at: status === 'notice_sent' ? at : null,
      removed_at: null,
      closed_at: null,
      events: [{ kind: 'opened', status: null, note: '', actor: null, at }],
      reporters: [],
      owner: null,
    }
    db.cases.push(c)
  }
  add(0, 'https://www.youtube.com/watch?v=sampleCopy01', 'viewer', 'new', 1)
  add(1, 'https://t.me/sample_pirate_channel/88', 'monitor', 'reviewing', 3)
  add(2, 'https://pirate-films.example/watch/sample', 'producer', 'notice_sent', 6)
  if (titles[3]) {
    db.hits.push({
      id: uuid(),
      title_id: titles[3].id,
      title: titles[3].title,
      video_id: 'sampleHit001',
      url: 'https://www.youtube.com/watch?v=sampleHit001',
      video_title: `${titles[3].title} FULL MOVIE (HD)`,
      channel_title: 'Movie Hub (sample)',
      published_at: iso(now - 4 * DAY),
      duration_sec: 5880,
      reason: 'Name matches; 1 h 38 min long (the title runs 98 min)',
      status: 'new',
      case_id: null,
      found_at: iso(now - DAY),
    })
  }
  db.seeded = true
}

function load(): Stored {
  const s = storage()
  let db: Stored
  if (!s) db = memory ??= empty()
  else {
    try {
      const raw = s.getItem(STORAGE_KEY)
      db = raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Stored>) } : empty()
    } catch {
      db = empty()
    }
  }
  if (!db.seeded) {
    seed(db)
    save(db)
  }
  return db
}

function save(db: Stored) {
  const s = storage()
  if (!s) memory = db
  else s.setItem(STORAGE_KEY, JSON.stringify(db))
}

/** Test helper: forget every code, case and suspect. */
export function resetProtection() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

// ---- Links -----------------------------------------------------------------------------------

const HOSTS: Record<Exclude<PiracyPlatform, 'website'>, string[]> = {
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
  telegram: ['t.me', 'telegram.me', 'telegram.org', 'telegram.dog'],
  facebook: ['facebook.com', 'fb.com', 'fb.watch', 'fb.me'],
  tiktok: ['tiktok.com'],
}
const NOISE = [
  'si',
  'feature',
  'fbclid',
  'igshid',
  'pp',
  'ab_channel',
  'is_from_webapp',
  'sender_device',
]
function hostOf(u: URL): string {
  let host = u.hostname.toLowerCase().replace(/\.$/, '')
  for (const prefix of ['www.', 'm.', 'mobile.', 'vm.', 'vt.', 'web.'])
    if (host.startsWith(prefix)) host = host.slice(prefix.length)
  return host
}

export function platformOf(raw: string): PiracyPlatform {
  const host = hostOf(new URL(raw))
  for (const [p, hosts] of Object.entries(HOSTS)) {
    if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) return p as PiracyPlatform
  }
  return 'website'
}

function clean(raw: string): string {
  const url = raw.trim()
  let u: URL | null = null
  try {
    u = new URL(url)
  } catch {
    u = null
  }
  if (
    !u ||
    !['http:', 'https:'].includes(u.protocol) ||
    !u.hostname.includes('.') ||
    u.username ||
    url.length > 2000
  ) {
    throw new MockError(
      422,
      'LINK_INVALID',
      'Paste the full link to the copy, starting with https://',
    )
  }
  return url
}

/** One copy under any spelling, as the API's key_of. */
export function keyOf(raw: string): string {
  const u = new URL(raw)
  let host = hostOf(u)
  let path = u.pathname.replace(/\/+$/, '') || '/'
  let params = [...u.searchParams].filter(([k]) => !k.startsWith('utm_') && !NOISE.includes(k))
  if (host === 'youtu.be') [host, params, path] = ['youtube.com', [['v', path.slice(1)]], '/watch']
  else if (host === 'youtube.com' && path.startsWith('/shorts/'))
    [params, path] = [[['v', path.split('/')[2] ?? '']], '/watch']
  else if (host === 'youtube.com' && path === '/watch') params = params.filter(([k]) => k === 'v')
  params.sort(([a], [b]) => a.localeCompare(b))
  return `${host}${path}?${new URLSearchParams(params).toString()}`
}

// ---- Watermarks (D-122) ----------------------------------------------------------------------

/** The code for a new playback session, or null when the title isn't watermarked. */
export function issueWatermark(
  titleId: string,
  sessionId: string,
  premiereLive: boolean,
): string | null {
  const db = load()
  const reason = premiereLive ? 'premiere' : db.protected[titleId] ? 'producer' : null
  if (!reason) return null
  const v = viewer()
  if (v && !db.accounts.some((a) => a.id === v.user.id)) {
    db.accounts.push({
      id: v.user.id,
      email: v.user.email,
      display_name: v.user.display_name,
      created_at: iso(Date.now()),
      suspended_at: null,
      suspended_reason: null,
      premiere_blocked: false,
      watermarked_sessions: 0,
    })
  }
  const code = randomCode()
  db.codes.push({
    code,
    session_id: sessionId,
    user_id: v?.user.id ?? null,
    title_id: titleId,
    reason,
    device: 'This browser (preview)',
    issued_at: iso(Date.now()),
  })
  const acc = db.accounts.find((a) => a.id === v?.user.id)
  if (acc) acc.watermarked_sessions += 1
  save(db)
  return show(code)
}

export function premiereBlocked(): boolean {
  const v = viewer()
  return !!v && load().accounts.some((a) => a.id === v.user.id && a.premiere_blocked)
}

// ---- Studio roles -----------------------------------------------------------------------------

function requireAdmin() {
  requireStudioRole('admin')
}
function requireStaff() {
  if (!studioAccess().staff)
    throw new MockError(403, 'STUDIO_FORBIDDEN', 'Your role can’t do that.')
}

export function trace(body: { code?: unknown }): TraceResult {
  requireAdmin()
  const text = String(body.code ?? '')
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
  if (text.length !== 8 || [...text].some((c) => !ALPHABET.includes(c))) {
    throw new MockError(
      422,
      'WATERMARK_CODE_INVALID',
      'That isn’t a watermark code: they are 8 letters and numbers, like ABCD-2345.',
    )
  }
  const db = load()
  const row = db.codes.find((c) => c.code === text)
  db.audit.unshift({ action: 'protection.trace', target: text, at: iso(Date.now()) })
  save(db)
  if (!row) {
    throw new MockError(
      404,
      'WATERMARK_CODE_NOT_FOUND',
      'No session had that code. Check it against the recording, or it may be older than the retention period.',
    )
  }
  const title = findTitle(row.title_id)
  return {
    code: show(row.code),
    issued_at: row.issued_at,
    reason: row.reason,
    title_id: row.title_id,
    title: title?.title ?? row.title_id,
    episode_id: null,
    session: {
      id: row.session_id,
      device: row.device,
      territory: 'NG',
      network_hash: 'a1b2c3d4e5f60718',
      party_id: null,
      started_at: row.issued_at,
      last_seen_at: iso(Date.parse(row.issued_at) + 95 * 60 * 1000),
      ended_at: iso(Date.parse(row.issued_at) + 96 * 60 * 1000),
      played_seconds: 5700,
    },
    account: db.accounts.find((a) => a.id === row.user_id) ?? null,
  }
}

function target(db: Stored, userId: string): StoredAccount {
  // The API finds the account first; every account exists there, so the order doesn't show.
  if (userId === viewer()?.user.id)
    throw new MockError(409, 'CANNOT_RESTRICT_SELF', 'You can’t restrict your own account.')
  const acc = db.accounts.find((a) => a.id === userId)
  if (!acc) throw new MockError(404, 'USER_NOT_FOUND', 'No such account.')
  if (isStaffAccount(acc.id)) {
    throw new MockError(
      409,
      'CANNOT_RESTRICT_STAFF',
      'This account has a Studio staff role. Remove the role first, then try again.',
    )
  }
  return acc
}

export function accountState(userId: string): TraceAccount {
  requireAdmin()
  const acc = load().accounts.find((a) => a.id === userId)
  if (!acc) throw new MockError(404, 'USER_NOT_FOUND', 'No such account.')
  return acc
}

export function restrict(
  userId: string,
  body: { block_premieres?: boolean; suspend?: boolean; reason?: unknown; code?: unknown },
): TraceAccount {
  requireAdmin()
  const block = body.block_premieres ?? true
  const suspend = body.suspend ?? true
  const reason = String(body.reason ?? '').trim()
  if (reason.length < 3)
    throw new MockError(422, 'VALIDATION_ERROR', 'Say why, in a few words.', {
      fields: { reason: 'Say why, in a few words.' },
    })
  if (!block && !suspend) throw new MockError(422, 'NOTHING_TO_DO', 'Choose at least one action.')
  const db = load()
  const acc = target(db, userId)
  if (block && !acc.premiere_blocked) {
    acc.premiere_blocked = true
    db.audit.unshift({ action: 'protection.premiere_block', target: acc.id, at: iso(Date.now()) })
  }
  if (suspend && !acc.suspended_at) {
    acc.suspended_at = iso(Date.now())
    acc.suspended_reason = reason
    setSuspended(acc.id, true)
    db.audit.unshift({ action: 'protection.suspend', target: acc.id, at: iso(Date.now()) })
  }
  issueAppeal(db, acc, reason, typeof body.code === 'string' ? body.code : null)
  save(db)
  return acc
}

// ---- Appeals (D-128) --------------------------------------------------------------------------

const APPEAL_WINDOW_DAYS = 60

function issueAppeal(db: Stored, acc: StoredAccount, reason: string, code: string | null) {
  for (const a of db.appeals)
    if (a.user_id === acc.id && a.status === 'invited') a.status = 'expired'
  const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const now = Date.now()
  db.appeals.unshift({
    id: uuid(),
    token,
    user_id: acc.id,
    email: acc.email,
    display_name: acc.display_name,
    status: 'invited',
    reason,
    suspended: !!acc.suspended_at,
    premieres: acc.premiere_blocked,
    code,
    message: null,
    restricted_at: iso(now),
    expires_at: iso(now + APPEAL_WINDOW_DAYS * 86_400_000),
    submitted_at: null,
    decided_at: null,
    decision_note: null,
  })
  const link = `/appeal?token=${token}`
  mockMail(
    acc.email,
    'Changes to your Afterglow account',
    `Our reason: ${reason} If you think we got this wrong, appeal: ${link}`,
    link,
  )
}

function byToken(db: Stored, token: string): StoredAppeal {
  const a = db.appeals.find((x) => x.token === token)
  if (!a || a.status === 'expired')
    throw new MockError(
      404,
      'APPEAL_LINK_INVALID',
      'This appeal link isn’t valid. Use the link in the latest email we sent you.',
    )
  if (a.status === 'invited' && Date.parse(a.expires_at) <= Date.now())
    throw new MockError(
      410,
      'APPEAL_LINK_EXPIRED',
      `Appeals close ${APPEAL_WINDOW_DAYS} days after the email. Reply to it to reach us.`,
    )
  return a
}

function appealView(a: StoredAppeal): AppealView {
  return {
    status: a.status,
    reason: a.reason,
    suspended: a.suspended,
    premieres: a.premieres,
    restricted_at: a.restricted_at,
    expires_at: a.expires_at,
    submitted_at: a.submitted_at,
    decided_at: a.decided_at,
  }
}

export function appeal(token: string): AppealView {
  return appealView(byToken(load(), token))
}

export function sendAppeal(token: string, body: { message?: unknown }): AppealView {
  const db = load()
  const a = byToken(db, token)
  const message = String(body.message ?? '').trim()
  if (message.length < 20 || message.length > 2000)
    throw new MockError(
      422,
      'VALIDATION_ERROR',
      'Tell us what happened, in 20 to 2,000 characters.',
      {
        fields: { message: 'Tell us what happened, in 20 to 2,000 characters.' },
      },
    )
  if (a.status !== 'invited')
    throw new MockError(409, 'APPEAL_ALREADY_SENT', 'You’ve sent this appeal. We’ll email you.')
  a.status = 'open'
  a.message = message
  a.submitted_at = iso(Date.now())
  db.audit.unshift({ action: 'protection.appeal_sent', target: a.id, at: a.submitted_at })
  save(db)
  return appealView(a)
}

function appealOut(db: Stored, a: StoredAppeal): Appeal {
  const { token, expires_at, ...rest } = a
  void [token, expires_at]
  const acc = db.accounts.find((x) => x.id === a.user_id)
  return {
    ...rest,
    still_suspended: !!acc?.suspended_at,
    still_blocked: !!acc?.premiere_blocked,
  }
}

export function appeals(url: URL): AppealPage {
  requireAdmin()
  const db = load()
  const decided = url.searchParams.get('status') === 'decided'
  const items = db.appeals
    .filter((a) =>
      decided ? a.status === 'upheld' || a.status === 'overturned' : a.status === 'open',
    )
    .sort((x, y) =>
      decided
        ? (y.decided_at ?? '').localeCompare(x.decided_at ?? '')
        : (x.submitted_at ?? '').localeCompare(y.submitted_at ?? ''),
    )
  return {
    items: items.map((a) => appealOut(db, a)),
    next_cursor: null,
    open: db.appeals.filter((a) => a.status === 'open').length,
  }
}

export function decideAppeal(id: string, body: { outcome?: unknown; note?: unknown }): Appeal {
  requireAdmin()
  const outcome = body.outcome
  const note = String(body.note ?? '').trim()
  if ((outcome !== 'upheld' && outcome !== 'overturned') || note.length < 3)
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose an outcome and write a note.', {
      fields: { note: 'Write a note for the account holder.' },
    })
  const db = load()
  const a = db.appeals.find((x) => x.id === id)
  if (!a || a.status === 'invited' || a.status === 'expired')
    throw new MockError(404, 'APPEAL_NOT_FOUND', 'No such appeal.')
  if (a.status !== 'open')
    throw new MockError(409, 'APPEAL_DECIDED', 'This appeal has already been decided.')
  const acc = db.accounts.find((x) => x.id === a.user_id)
  if (outcome === 'overturned' && acc) {
    if (a.premieres) acc.premiere_blocked = false
    if (a.suspended) {
      acc.suspended_at = null
      acc.suspended_reason = null
      setSuspended(acc.id, false)
    }
  }
  a.status = outcome
  a.decided_at = iso(Date.now())
  a.decision_note = note
  db.audit.unshift({ action: `protection.appeal_${outcome}`, target: a.id, at: a.decided_at })
  mockMail(
    a.email,
    outcome === 'overturned'
      ? 'Your Afterglow appeal: restriction lifted'
      : 'Your Afterglow appeal: decision upheld',
    `Our note: ${note}`,
    '/home',
  )
  save(db)
  return appealOut(db, a)
}

export function lift(
  userId: string,
  body: { premieres?: boolean; suspension?: boolean },
): TraceAccount {
  requireAdmin()
  const db = load()
  const acc = target(db, userId)
  if (body.premieres) acc.premiere_blocked = false
  if (body.suspension) {
    acc.suspended_at = null
    acc.suspended_reason = null
    setSuspended(acc.id, false)
  }
  save(db)
  return acc
}

export function titleProtection(titleId: string): TitleProtection {
  if (!studioAccess(titleId).owns) throw new MockError(404, 'TITLE_NOT_FOUND', 'No such title.')
  const at = load().protected[titleId]
  return { title_id: titleId, watermark_always: !!at, updated_at: at ?? null }
}

export function setTitleProtection(
  titleId: string,
  body: { watermark_always?: unknown },
): TitleProtection {
  if (!studioAccess(titleId).owns) throw new MockError(404, 'TITLE_NOT_FOUND', 'No such title.')
  const db = load()
  const at = iso(Date.now())
  if (body.watermark_always === true) db.protected[titleId] = at
  else delete db.protected[titleId]
  save(db)
  return { title_id: titleId, watermark_always: body.watermark_always === true, updated_at: at }
}

// ---- Reports and takedowns (D-124, D-125) ---------------------------------------------------

function out(c: StoredCase): TakedownCase {
  const { url_key, events, reporters, owner, ...rest } = c
  void [url_key, events, reporters, owner]
  return rest
}

function openCase(
  db: Stored,
  titleId: string,
  raw: string,
  platform: PiracyPlatform | null | undefined,
  source: StoredCase['source'],
  actor: string | null,
  note: string,
) {
  const url = clean(raw)
  const key = keyOf(url)
  const title = findTitle(titleId)
  if (!title) throw new MockError(404, 'TITLE_NOT_FOUND', 'No such title.')
  const at = iso(Date.now())
  const found = db.cases.find((c) => c.title_id === titleId && c.url_key === key)
  if (found) {
    if (found.status === 'removed') {
      found.status = 'new'
      found.closed_at = null
      found.events.push({
        kind: 'status',
        status: 'new',
        note: 'Reported again after it was removed',
        actor,
        at,
      })
    }
    found.updated_at = at
    return found
  }
  const c: StoredCase = {
    id: uuid(),
    title_id: titleId,
    title: title.title,
    platform: platform ?? platformOf(url),
    url,
    url_key: key,
    status: 'new',
    source,
    reports: 0,
    created_at: at,
    updated_at: at,
    notice_sent_at: null,
    removed_at: null,
    closed_at: null,
    events: [{ kind: 'opened', status: null, note, actor, at }],
    reporters: [],
    owner: source === 'producer' ? actor : null,
  }
  db.cases.push(c)
  return c
}

export function report(body: {
  title_id?: unknown
  url?: unknown
  platform?: PiracyPlatform | null
  note?: unknown
}) {
  const v = viewer()
  if (!v) throw new MockError(401, 'AUTH_REQUIRED', 'Sign in to report a copy.')
  const db = load()
  const c = openCase(
    db,
    String(body.title_id ?? ''),
    String(body.url ?? ''),
    body.platform,
    'viewer',
    null,
    '',
  )
  if (!c.reporters.includes(v.user.id)) {
    c.reporters.push(v.user.id)
    c.reports += 1
    c.events.push({
      kind: 'reported',
      status: null,
      note: String(body.note ?? ''),
      actor: null,
      at: iso(Date.now()),
    })
  }
  save(db)
  return { received: true, platform: c.platform }
}

export function requestTakedown(body: {
  title_id?: unknown
  url?: unknown
  platform?: PiracyPlatform | null
  note?: unknown
}): TakedownCase {
  const titleId = String(body.title_id ?? '')
  const access = studioAccess(titleId)
  if (!access.owns) throw new MockError(404, 'TITLE_NOT_FOUND', 'No such title.')
  const db = load()
  const name = viewer()?.user.display_name ?? null
  const c = openCase(
    db,
    titleId,
    String(body.url ?? ''),
    body.platform,
    access.staff ? 'staff' : 'producer',
    name,
    String(body.note ?? ''),
  )
  if (!access.staff) c.owner = access.id
  save(db)
  return out(c)
}

function visibleCases(db: Stored) {
  const access = studioAccess()
  return access.staff
    ? db.cases
    : db.cases.filter((c) => c.owner === access.id || studioAccess(c.title_id).owns)
}

export function takedowns(url: URL): TakedownPage {
  const db = load()
  const status = url.searchParams.get('status') as TakedownStatus | null
  const platform = url.searchParams.get('platform')
  const openOnly = url.searchParams.get('open_only') !== 'false'
  let rows = visibleCases(db).filter((c) => !platform || c.platform === platform)
  const counts = Object.fromEntries(
    STATUSES.map((s) => [s, rows.filter((c) => c.status === s).length]),
  ) as Record<TakedownStatus, number>
  rows = status
    ? rows.filter((c) => c.status === status)
    : openOnly
      ? rows.filter((c) => !CLOSED.includes(c.status))
      : rows
  rows = [...rows].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return { items: rows.map(out), next_cursor: null, counts }
}

function findCase(db: Stored, id: string): StoredCase {
  const c = visibleCases(db).find((x) => x.id === id)
  if (!c) throw new MockError(404, 'TAKEDOWN_NOT_FOUND', 'No such case.')
  return c
}

export function takedown(id: string): TakedownDetail {
  const db = load()
  const c = findCase(db, id)
  return { ...out(c), events: c.events, can_manage: studioAccess().staff }
}

export function setStatus(id: string, body: { status?: unknown; note?: unknown }): TakedownDetail {
  requireStaff()
  const status = body.status as TakedownStatus
  if (!STATUSES.includes(status)) throw new MockError(422, 'VALIDATION_ERROR', 'Choose a status.')
  const db = load()
  const c = findCase(db, id)
  if (c.status !== status) {
    const at = iso(Date.now())
    if (status === 'notice_sent' && !c.notice_sent_at) c.notice_sent_at = at
    if (status === 'removed') c.removed_at = at
    c.closed_at = CLOSED.includes(status) ? at : null
    c.status = status
    c.updated_at = at
    c.events.push({
      kind: 'status',
      status,
      note: String(body.note ?? ''),
      actor: viewer()?.user.display_name ?? null,
      at,
    })
    save(db)
  }
  return takedown(id)
}

export function addNote(id: string, body: { note?: unknown }): TakedownDetail {
  const note = String(body.note ?? '').trim()
  if (!note) throw new MockError(422, 'VALIDATION_ERROR', 'Write a note.')
  const db = load()
  const c = findCase(db, id)
  const at = iso(Date.now())
  c.events.push({
    kind: 'note',
    status: null,
    note,
    actor: viewer()?.user.display_name ?? null,
    at,
  })
  c.updated_at = at
  save(db)
  return takedown(id)
}

const WHERE: Record<PiracyPlatform, string> = {
  youtube:
    'YouTube’s copyright removal webform (YouTube Help → Policies → Copyright → Submit a copyright removal request), signed in to the rights owner’s Google account.',
  telegram:
    'Email dmca@telegram.org (the copyright address in Telegram’s FAQ) with the link to the channel post.',
  facebook:
    'Meta’s copyright report form (Facebook Help Centre → Intellectual property → Copyright → Report a violation).',
  tiktok:
    'TikTok’s intellectual property infringement report form (TikTok Support → Report a problem → Intellectual property).',
  website:
    'The site’s abuse or copyright contact, or its hosting provider’s abuse address (find it with a WHOIS look-up on the domain).',
}

export function notice(id: string): TakedownNotice {
  requireStaff()
  const c = findCase(load(), id)
  const title = findTitle(c.title_id)
  const work = `${c.title} (${title?.year ?? ''})`
  const body = [
    REVIEW_NOTE,
    '',
    `Date: ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`,
    `To: ${c.platform === 'website' ? 'Site operator' : c.platform[0]!.toUpperCase() + c.platform.slice(1)}`,
    '',
    `I write on behalf of [Rights owner's legal name], the owner of the copyright in the ${title?.kind === 'series' ? 'series' : 'film'} "${work}", which is licensed for streaming on Afterglow.`,
    '',
    'The following material copies the work without permission:',
    `  ${c.url}`,
    '',
    'Please remove it or disable access to it.',
    '',
    'I have a good-faith belief that this use is not authorised by the copyright owner, its agent or the law. The information in this notice is accurate, and I am authorised to act on behalf of the owner.',
    '',
    '[Name of the person sending this]',
    "For [Rights owner's legal name]",
    '[Contact email]',
    '',
    'Signature: [signature]',
  ].join('\n')
  return {
    platform: c.platform,
    subject: `Copyright infringement notice: ${work}`,
    body,
    where_to_send: WHERE[c.platform],
    review_note: REVIEW_NOTE,
  }
}

export function noticeCopied(id: string): void {
  requireStaff()
  const db = load()
  const c = findCase(db, id)
  c.events.push({
    kind: 'notice',
    status: null,
    note: 'Notice draft copied',
    actor: viewer()?.user.display_name ?? null,
    at: iso(Date.now()),
  })
  save(db)
}

// ---- YouTube suspects (D-126) ---------------------------------------------------------------

export function monitorStatus(): MonitorStatus {
  requireStaff()
  return {
    enabled: false,
    searches_per_day: 40,
    searched_today: 0,
    last_run_at: null,
    titles_never_searched: allTitles().length,
  }
}

export function hits(url: URL): { items: MonitorHit[]; next_cursor: string | null } {
  requireStaff()
  const status = url.searchParams.get('status') ?? 'new'
  return { items: load().hits.filter((h) => h.status === status), next_cursor: null }
}

export function reviewHit(id: string, action: 'dismiss' | 'open_case'): MonitorHit {
  requireStaff()
  const db = load()
  const hit = db.hits.find((h) => h.id === id)
  if (!hit) throw new MockError(404, 'MONITOR_HIT_NOT_FOUND', 'No such suspect.')
  if (hit.status !== 'new')
    throw new MockError(409, 'MONITOR_HIT_REVIEWED', 'This suspect was already reviewed.')
  if (action === 'open_case') {
    const c = openCase(
      db,
      hit.title_id,
      hit.url,
      'youtube',
      'monitor',
      viewer()?.user.display_name ?? null,
      `Found by the daily YouTube search: ${hit.video_title} (${hit.channel_title})`,
    )
    hit.case_id = c.id
    hit.status = 'case_opened'
  } else hit.status = 'dismissed'
  save(db)
  return hit
}

export function runMonitor(): never {
  requireAdmin()
  throw new MockError(409, 'MONITOR_OFF', 'Set YOUTUBE_API_KEY to turn on the YouTube search.')
}

// "Export my data" (D-134): watermark codes, piracy reports and appeals (never the link token).
registerAccountData({
  exportFor: (userId) => {
    const db = load()
    return {
      records: {
        watermark_codes: db.codes.filter((c) => c.user_id === userId),
        piracy_reports: db.cases
          .filter((c) => c.reporters.includes(userId))
          .map((c) => ({ case_id: c.id, title_id: c.title_id, platform: c.platform })),
        restriction_appeals: db.appeals
          .filter((a) => a.user_id === userId)
          .map((a) => {
            const { token, ...kept } = a
            void token // the link token stays out, as on the API
            return kept
          }),
      },
    }
  },
  remove: (userId) => {
    const db = load()
    db.codes = db.codes.filter((c) => c.user_id !== userId)
    db.appeals = db.appeals.filter((a) => a.user_id !== userId)
    save(db)
  },
})
