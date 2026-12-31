// Mock accounts "server" (spec 8.1, 8.2, 13): users, sessions, profiles, email tokens, a preview
// outbox, and each profile's library. The mock runs in-process in the browser (D-028), so its
// state persists in this browser's localStorage; on the server (SSR) every caller is a guest.
// The real API (Increment 4) uses Argon2, httpOnly cookies, CSRF protection and real email; the
// rules below (validation, sign-in slowdowns, sign-up links, no account enumeration, deletion
// grace period, idempotent merge) mirror it (D-066).
import { liveViewer } from '@/mocks/identity'
import type {
  AccountExport,
  AccountSettings,
  AvatarKey,
  DeviceSession,
  DataModeSetting,
  Library,
  Profile,
  ProfilePreferences,
  NotificationCategory,
  ProgressRecord,
  SessionInfo,
  User,
  WatchlistItem,
} from '../../lib/api/types.ts'
import { AVATARS, NOTIFICATION_CATEGORIES, NOTIFICATION_CHANNELS } from '../../lib/api/types.ts'
import { MockError } from './errors.ts'

const STORAGE_KEY = 'afterglow:mock-api:v1'
const MAX_PROFILES = 5
const MAX_WATCHLIST = 500
const MAX_PROGRESS = 100
// Failed sign-ins slow down, never lock (D-066): free for 3 failures in an hour, then 1, 2, 4…
// seconds up to 30, and from the third failure on a human check (Turnstile) is needed.
const BACKOFF_FREE = 3
const BACKOFF_CAP_S = 30
const BACKOFF_WINDOW_MS = 60 * 60_000
const CHALLENGE_AFTER = 3
const VERIFY_TTL_MS = 24 * 60 * 60_000
const RESET_TTL_MS = 60 * 60_000
const SIGNUP_TTL_MS = 24 * 60 * 60_000
const SIGNUP_EMAILS_PER_HOUR = 3
const DELETION_GRACE_MS = 7 * 24 * 60 * 60_000
export const KIDS_MAX_AGE = 10

interface StoredUser extends User {
  password: { salt: string; hash: string } | null
  /** Set while the account waits to be deleted (ms since epoch). */
  delete_after?: number | null
  /** Set while staff have suspended the account (P4, D-123). */
  suspended?: boolean
}

interface Token {
  token: string
  kind: 'verify' | 'reset' | 'undelete'
  user_id: string
  expires: number
}

/** A sign-up waiting for its email link: the account is made when the link is opened. */
interface PendingSignup {
  token: string
  email: string
  display_name: string
  password: { salt: string; hash: string }
  expires: number
}

interface Backoff {
  count: number
  last: number
  until: number
}

export interface MockEmail {
  id: string
  to: string
  subject: string
  text: string
  /** The one action link the email carries. */
  link: string
  sent_at: string
}

interface Db {
  users: StoredUser[]
  profiles: Record<string, Profile[]>
  session: {
    id: string
    user_id: string
    profile_id: string | null
    created_at: string
    label: string
  } | null
  settings: Record<string, AccountSettings>
  tokens: Token[]
  outbox: MockEmail[]
  libraries: Record<string, Library>
  /** Idempotency keys of guest merges already applied, per profile. */
  merges: Record<string, string[]>
  backoff: Record<string, Backoff>
  pending: PendingSignup[]
  signupSends: Record<string, number[]>
}

const empty = (): Db => ({
  users: [],
  profiles: {},
  session: null,
  settings: {},
  tokens: [],
  outbox: [],
  libraries: {},
  merges: {},
  backoff: {},
  pending: [],
  signupSends: {},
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

/** Runs a change against the stored state and saves it. */
function change<T>(fn: (db: Db) => T): T {
  const db = load()
  const result = fn(db)
  save(db)
  return result
}

/** Test helper: forget every account. */
export function resetAccounts() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
const randomToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

async function hashPassword(password: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${password}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const normEmail = (email: unknown) => (typeof email === 'string' ? email.trim().toLowerCase() : '')

function validationError(fields: Record<string, string>): MockError {
  return new MockError(
    422,
    'VALIDATION_ERROR',
    Object.values(fields)[0] ?? 'Check the form.',
    Object.entries(fields).map(([loc, msg]) => ({ loc: ['body', loc], msg, type: 'value_error' })),
  )
}

function checkPassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.'
  if (password.length > 128) return 'Use at most 128 characters.'
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password))
    return 'Use letters and at least one number.'
  return null
}

const publicUser = (u: StoredUser): User => ({
  id: u.id,
  email: u.email,
  display_name: u.display_name,
  email_verified: u.email_verified,
  providers: [...u.providers],
  created_at: u.created_at,
})

function newProfile(name: string, over: Partial<Profile> = {}): Profile {
  return {
    id: id('prf'),
    name,
    avatar: 'ember',
    kids: false,
    max_age: null,
    data_mode: 'auto',
    preferences: { genres: [], countries: [], languages: [] },
    onboarded: false,
    circles: !(over.kids ?? false),
    ...over,
  }
}

function sendEmail(db: Db, to: string, subject: string, text: string, link: string) {
  db.outbox.unshift({ id: id('eml'), to, subject, text, link, sent_at: new Date().toISOString() })
  db.outbox = db.outbox.slice(0, 50)
}

function issueToken(db: Db, kind: Token['kind'], userId: string): string {
  const token = randomToken()
  db.tokens = db.tokens.filter((t) => !(t.kind === kind && t.user_id === userId))
  db.tokens.push({
    token,
    kind,
    user_id: userId,
    expires:
      Date.now() +
      (kind === 'verify' ? VERIFY_TTL_MS : kind === 'reset' ? RESET_TTL_MS : DELETION_GRACE_MS),
  })
  return token
}

/** Only paths on our own site: never an open redirect. */
function safeNext(value: unknown): string {
  return typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\')
    ? value.slice(0, 200)
    : '/home'
}

const day = (ms: number) =>
  new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

function backoffDelay(count: number): number {
  return count <= BACKOFF_FREE ? 0 : Math.min(BACKOFF_CAP_S, 2 ** (count - BACKOFF_FREE - 1))
}

function deletionPending(user: StoredUser): MockError {
  return new MockError(
    409,
    'ACCOUNT_DELETION_PENDING',
    `This account is set to be deleted on ${day(user.delete_after ?? Date.now())}. Use the link we emailed you to keep it.`,
  )
}

/** Erases accounts whose 7-day grace period has ended (the real API's hourly task). */
function purgeDue(db: Db) {
  const now = Date.now()
  for (const user of db.users.filter((u) => u.delete_after && u.delete_after <= now)) {
    erase(db, user)
  }
}

function erase(d: Db, user: StoredUser) {
  for (const p of d.profiles[user.id] ?? []) {
    delete d.libraries[p.id]
    delete d.merges[p.id]
  }
  delete d.profiles[user.id]
  delete d.settings[user.id]
  d.users = d.users.filter((u) => u.id !== user.id)
  d.tokens = d.tokens.filter((t) => t.user_id !== user.id)
  d.outbox = d.outbox.filter((m) => m.to !== user.email)
  delete d.backoff[user.email]
  if (d.session?.user_id === user.id) d.session = null
  for (const h of hooks) h.remove(user.id)
}

function sendVerification(db: Db, user: StoredUser) {
  const token = issueToken(db, 'verify', user.id)
  sendEmail(
    db,
    user.email,
    'Verify your email for Afterglow',
    `Hi ${user.display_name}, confirm this address to finish setting up your account.`,
    `/verify?token=${token}`,
  )
}

function takeToken(db: Db, kind: Token['kind'], token: unknown): StoredUser {
  const found = db.tokens.find((t) => t.kind === kind && t.token === token)
  if (!found || found.expires < Date.now()) {
    throw new MockError(400, 'TOKEN_INVALID', 'This link has expired or was already used.')
  }
  db.tokens = db.tokens.filter((t) => t !== found)
  const user = db.users.find((u) => u.id === found.user_id)
  if (!user) throw new MockError(400, 'TOKEN_INVALID', 'This link has expired or was already used.')
  return user
}

/** "Chrome on Android" from a user agent: enough to recognise a device, no fingerprint. */
export function deviceLabel(ua: string): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'this device'
  return `${browser} on ${os}`
}

function startSession(db: Db, user: StoredUser) {
  const profiles = db.profiles[user.id] ?? []
  // With one profile there is nobody to ask "Who's watching?".
  db.session = {
    id: id('ses'),
    user_id: user.id,
    profile_id: profiles.length === 1 ? (profiles[0]?.id ?? null) : null,
    created_at: new Date().toISOString(),
    label: deviceLabel(typeof navigator === 'undefined' ? '' : navigator.userAgent),
  }
}

function current(db: Db): { user: StoredUser; profile: Profile | null } | null {
  if (!db.session) return null
  const user = db.users.find((u) => u.id === db.session?.user_id)
  if (!user || user.delete_after || user.suspended) return null
  const profile = (db.profiles[user.id] ?? []).find((p) => p.id === db.session?.profile_id) ?? null
  return { user, profile }
}

function requireUser(db: Db) {
  const c = current(db)
  if (!c) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  return c
}

function requireProfile(db: Db) {
  const c = requireUser(db)
  if (!c.profile) throw new MockError(409, 'PROFILE_REQUIRED', 'Choose who is watching first.')
  return { user: c.user, profile: c.profile }
}

// ---- Session ----------------------------------------------------------------------------------

export function sessionInfo(): SessionInfo {
  const db = load()
  const c = current(db)
  if (!c) return { user: null, profile: null, profiles_count: 0 }
  return {
    user: publicUser(c.user),
    profile: c.profile,
    profiles_count: (db.profiles[c.user.id] ?? []).length,
  }
}

/** Who is asking, for server-side rules (guest playback, kids limits). */
export function viewer(): { user: User; profile: Profile | null } | null {
  const bridged = liveViewer()
  if (bridged !== undefined) return bridged
  const c = current(load())
  return c ? { user: publicUser(c.user), profile: c.profile } : null
}

/** Always answers "check your email", whether or not the address has an account (D-066). */
export async function signup(body: {
  email?: unknown
  password?: unknown
  display_name?: unknown
  next?: unknown
}): Promise<{ status: 'check_email'; email: string }> {
  const email = normEmail(body.email)
  const name = typeof body.display_name === 'string' ? body.display_name.trim() : ''
  const errors: Record<string, string> = {}
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.'
  if (name.length < 1 || name.length > 40) errors.display_name = 'Enter a name up to 40 characters.'
  const pw = checkPassword(body.password)
  if (pw) errors.password = pw
  if (Object.keys(errors).length) throw validationError(errors)
  const salt = randomToken()
  const hash = await hashPassword(String(body.password), salt)
  change((db) => {
    purgeDue(db)
    const now = Date.now()
    const sends = (db.signupSends[email] ?? []).filter((t) => now - t < 60 * 60_000)
    if (sends.length >= SIGNUP_EMAILS_PER_HOUR) return
    db.signupSends[email] = [...sends, now]
    const existing = db.users.find((u) => u.email === email)
    if (existing) {
      sendEmail(
        db,
        email,
        'About signing up for Afterglow',
        `Hi ${existing.display_name}, someone tried to create an Afterglow account with this address, but you already have one. Sign in, or use “Forgot password” if you need a new password.`,
        '/login',
      )
      return
    }
    const token = randomToken()
    db.pending.push({
      token,
      email,
      display_name: name,
      password: { salt, hash },
      expires: now + SIGNUP_TTL_MS,
    })
    sendEmail(
      db,
      email,
      'Verify your email for Afterglow',
      `Hi ${name}, confirm this address to finish setting up your account.`,
      `/verify?token=${token}&next=${encodeURIComponent(safeNext(body.next)).replace(/%2F/g, '/')}`,
    )
  })
  return { status: 'check_email', email }
}

export async function login(body: {
  email?: unknown
  password?: unknown
  challenge?: unknown
}): Promise<SessionInfo> {
  const email = normEmail(body.email)
  change(purgeDue)
  const db = load()
  const now = Date.now()
  const prior = db.backoff[email]
  const active = prior && now - prior.last < BACKOFF_WINDOW_MS ? prior : null
  if (active && active.until > now) {
    const wait = Math.ceil((active.until - now) / 1000)
    throw new MockError(
      429,
      'RATE_LIMITED',
      `Too many tries. Wait ${wait} ${wait === 1 ? 'second' : 'seconds'}, then try again.`,
      { retry_after_sec: wait },
    )
  }
  if (
    active &&
    active.count >= CHALLENGE_AFTER &&
    !(typeof body.challenge === 'string' && body.challenge)
  ) {
    throw new MockError(
      403,
      'CHALLENGE_REQUIRED',
      'Confirm you’re not a robot, then sign in again.',
    )
  }
  const user = db.users.find((u) => u.email === email)
  const ok =
    user?.password &&
    typeof body.password === 'string' &&
    (await hashPassword(body.password, user.password.salt)) === user.password.hash
  if (!user || !ok) {
    const count = (active?.count ?? 0) + 1
    change((d) => {
      d.backoff[email] = { count, last: now, until: now + backoffDelay(count) * 1000 }
    })
    // Same answer whether or not the account exists (no enumeration).
    throw new MockError(401, 'INVALID_CREDENTIALS', 'That email and password do not match.', {
      challenge_required: count >= CHALLENGE_AFTER,
    })
  }
  if (user.suspended) {
    throw new MockError(
      403,
      'ACCOUNT_SUSPENDED',
      'This account is suspended. Contact support if you think this is a mistake.',
    )
  }
  if (user.delete_after) throw deletionPending(user)
  change((d) => {
    delete d.backoff[email]
    const u = d.users.find((x) => x.id === user.id)
    if (u) startSession(d, u)
  })
  return sessionInfo()
}

/** Studio's suspension (P4, D-123): signs the account out everywhere until it is lifted. */
export function setSuspended(userId: string, suspended: boolean): void {
  change((db) => {
    const u = db.users.find((x) => x.id === userId)
    if (u) u.suspended = suspended || undefined
  })
}

export function logout(): void {
  change((db) => {
    db.session = null
  })
}

/** Mock of Google sign-in: what Google would share, typed on the preview page. */
export function googleMock(body: { email?: unknown; name?: unknown }): SessionInfo {
  const email = normEmail(body.email)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const errors: Record<string, string> = {}
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.'
  if (name.length < 1 || name.length > 40) errors.name = 'Enter a name up to 40 characters.'
  if (Object.keys(errors).length) throw validationError(errors)
  change((db) => {
    purgeDue(db)
    let user = db.users.find((u) => u.email === email)
    if (user?.delete_after) throw deletionPending(user)
    if (!user) {
      user = {
        id: id('usr'),
        email,
        display_name: name,
        email_verified: true,
        providers: ['google'],
        created_at: new Date().toISOString(),
        password: null,
      }
      db.users.push(user)
      db.profiles[user.id] = [newProfile(name)]
    } else {
      // Google vouches for the address, so linking marks it verified.
      user.email_verified = true
      if (!user.providers.includes('google')) user.providers.push('google')
    }
    startSession(db, user)
  })
  return sessionInfo()
}

/** A sign-up link (creates the account and signs in) or an address check for an account. */
export function verifyEmail(body: { token?: unknown }): SessionInfo {
  change((db) => {
    const pending = db.pending.find((p) => p.token === body.token)
    if (!pending) {
      const user = takeToken(db, 'verify', body.token)
      user.email_verified = true
      return
    }
    // Every pending sign-up for the address ends here: one account per address.
    db.pending = db.pending.filter((p) => p.email !== pending.email)
    if (pending.expires < Date.now()) {
      throw new MockError(400, 'TOKEN_INVALID', 'This link has expired or was already used.')
    }
    if (db.users.some((u) => u.email === pending.email)) {
      throw new MockError(
        409,
        'ACCOUNT_EXISTS',
        'This email already has an account. Sign in instead.',
      )
    }
    const user: StoredUser = {
      id: id('usr'),
      email: pending.email,
      display_name: pending.display_name,
      email_verified: true,
      providers: ['password'],
      created_at: new Date().toISOString(),
      password: pending.password,
    }
    db.users.push(user)
    db.profiles[user.id] = [newProfile(pending.display_name.slice(0, 20))]
    startSession(db, user)
  })
  return sessionInfo()
}

/** The link in the deletion email: keeps an account that was set to be deleted. */
export function restoreAccount(body: { token?: unknown }): void {
  change((db) => {
    const user = takeToken(db, 'undelete', body.token)
    user.delete_after = null
  })
}

export function resendVerification(): void {
  change((db) => {
    const { user } = requireUser(db)
    if (!user.email_verified) sendVerification(db, user)
  })
}

/** Always succeeds, so nobody can learn which addresses have accounts. */
export function forgotPassword(body: { email?: unknown }): void {
  const email = normEmail(body.email)
  if (!EMAIL_RE.test(email)) throw validationError({ email: 'Enter a valid email address.' })
  change((db) => {
    const user = db.users.find((u) => u.email === email)
    if (!user) return
    const token = issueToken(db, 'reset', user.id)
    sendEmail(
      db,
      user.email,
      'Reset your Afterglow password',
      'Someone asked to reset your password. If it was you, choose a new one. If not, ignore this email.',
      `/reset?token=${token}`,
    )
  })
}

export async function resetPassword(body: { token?: unknown; password?: unknown }): Promise<void> {
  const pw = checkPassword(body.password)
  if (pw) throw validationError({ password: pw })
  const salt = randomToken()
  const hash = await hashPassword(String(body.password), salt)
  change((db) => {
    const user = takeToken(db, 'reset', body.token)
    user.password = { salt, hash }
    if (!user.providers.includes('password')) user.providers.push('password')
    // A reset signs out every session (here: the device's one), and lifts any slowdown.
    db.session = null
    delete db.backoff[user.email]
  })
}

/** Another mock area "sends" an email (it lands in the preview outbox, like the API's). */
export function mockMail(to: string, subject: string, text: string, link: string): void {
  change((db) => sendEmail(db, normEmail(to), subject, text, link))
}

/** Preview-only: the emails this mock "sent" to an address (mock mode has no mail server). */
export function outboxFor(email: unknown): MockEmail[] {
  const to = normEmail(email)
  return load().outbox.filter((m) => m.to === to)
}

// ---- Profiles ---------------------------------------------------------------------------------

export function listProfiles(): Profile[] {
  const db = load()
  const { user } = requireUser(db)
  return db.profiles[user.id] ?? []
}

function profileInput(body: Record<string, unknown>, partial: boolean) {
  const out: Partial<Profile> = {}
  const errors: Record<string, string> = {}
  if (!partial || 'name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 1 || name.length > 20) errors.name = 'Enter a name up to 20 characters.'
    else out.name = name
  }
  if ('avatar' in body) {
    if (AVATARS.includes(body.avatar as AvatarKey)) out.avatar = body.avatar as AvatarKey
    else errors.avatar = 'Pick one of the avatars.'
  }
  if ('kids' in body) {
    out.kids = body.kids === true
    out.max_age = out.kids ? KIDS_MAX_AGE : null
  }
  if ('data_mode' in body) {
    const modes: DataModeSetting[] = ['auto', 'saver', 'standard', 'high', 'best']
    if (modes.includes(body.data_mode as DataModeSetting))
      out.data_mode = body.data_mode as DataModeSetting
    else errors.data_mode = 'Unknown data mode.'
  }
  if ('preferences' in body) {
    const p = body.preferences as Partial<ProfilePreferences> | null
    const list = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 30) : []
    out.preferences = {
      genres: list(p?.genres),
      countries: list(p?.countries),
      languages: list(p?.languages),
    }
  }
  if ('onboarded' in body) out.onboarded = body.onboarded === true
  // Kids profiles start with Movie Circles off; switching kids on or off resets the default
  // unless the same change says otherwise (as the API does, D-077).
  if ('circles' in body) out.circles = body.circles === true
  else if ('kids' in body) out.circles = !out.kids
  if (Object.keys(errors).length) throw validationError(errors)
  return out
}

export function createProfile(body: Record<string, unknown>): Profile {
  return change((db) => {
    const { user } = requireUser(db)
    const list = (db.profiles[user.id] ??= [])
    if (list.length >= MAX_PROFILES) {
      throw new MockError(
        409,
        'PROFILE_LIMIT',
        `An account can have up to ${MAX_PROFILES} profiles.`,
      )
    }
    const input = profileInput(body, false)
    const profile = newProfile(input.name ?? 'Profile', input)
    list.push(profile)
    return profile
  })
}

export function updateProfile(profileId: string, body: Record<string, unknown>): Profile {
  return change((db) => {
    const { user } = requireUser(db)
    const profile = (db.profiles[user.id] ?? []).find((p) => p.id === profileId)
    if (!profile) throw new MockError(404, 'PROFILE_NOT_FOUND', 'We could not find that profile.')
    Object.assign(profile, profileInput(body, true))
    return profile
  })
}

export function deleteProfile(profileId: string): void {
  change((db) => {
    const { user } = requireUser(db)
    const list = db.profiles[user.id] ?? []
    if (!list.some((p) => p.id === profileId)) {
      throw new MockError(404, 'PROFILE_NOT_FOUND', 'We could not find that profile.')
    }
    if (list.length === 1) {
      throw new MockError(409, 'LAST_PROFILE', 'An account needs at least one profile.')
    }
    db.profiles[user.id] = list.filter((p) => p.id !== profileId)
    delete db.libraries[profileId]
    if (db.session?.profile_id === profileId) db.session.profile_id = null
  })
}

export function selectProfile(profileId: string): SessionInfo {
  change((db) => {
    const { user } = requireUser(db)
    if (!(db.profiles[user.id] ?? []).some((p) => p.id === profileId)) {
      throw new MockError(404, 'PROFILE_NOT_FOUND', 'We could not find that profile.')
    }
    if (db.session) db.session.profile_id = profileId
  })
  return sessionInfo()
}

// ---- Library ----------------------------------------------------------------------------------

const libraryOf = (db: Db, profileId: string): Library =>
  (db.libraries[profileId] ??= { watchlist: [], progress: [] })

export function getLibrary(): Library {
  const db = load()
  const { profile } = requireProfile(db)
  return db.libraries[profile.id] ?? { watchlist: [], progress: [] }
}

const isItem = (x: unknown): x is WatchlistItem =>
  typeof x === 'object' &&
  x !== null &&
  typeof (x as WatchlistItem).id === 'string' &&
  typeof (x as WatchlistItem).added_at === 'string'

const isRecord = (x: unknown): x is ProgressRecord =>
  typeof x === 'object' &&
  x !== null &&
  typeof (x as ProgressRecord).title_id === 'string' &&
  typeof (x as ProgressRecord).position_sec === 'number' &&
  typeof (x as ProgressRecord).updated_at === 'string' &&
  typeof (x as ProgressRecord).episodes === 'object'

export function putWatchlist(body: { items?: unknown }): Library {
  const items = body.items
  if (!Array.isArray(items)) throw validationError({ items: 'Send the list of items.' })
  return change((db) => {
    const { profile } = requireProfile(db)
    const lib = libraryOf(db, profile.id)
    lib.watchlist = items.filter(isItem).slice(0, MAX_WATCHLIST)
    return lib
  })
}

export function putProgress(body: unknown): Library {
  if (!isRecord(body)) throw validationError({ body: 'Send a progress record.' })
  return change((db) => {
    const { profile } = requireProfile(db)
    const lib = libraryOf(db, profile.id)
    lib.progress = [body, ...lib.progress.filter((p) => p.title_id !== body.title_id)].slice(
      0,
      MAX_PROGRESS,
    )
    return lib
  })
}

export function deleteProgress(titleId: string): Library {
  return change((db) => {
    const { profile } = requireProfile(db)
    const lib = libraryOf(db, profile.id)
    lib.progress = lib.progress.filter((p) => p.title_id !== titleId)
    return lib
  })
}

/** Lossless union of two libraries: every title kept; the newer progress wins per title. */
export function mergeLibraries(account: Library, guest: Library): Library {
  const watch = new Map<string, WatchlistItem>()
  for (const item of [...account.watchlist, ...guest.watchlist]) {
    const seen = watch.get(item.id)
    if (!seen || item.added_at < seen.added_at) watch.set(item.id, item)
  }
  const progress = new Map<string, ProgressRecord>()
  for (const rec of [...account.progress, ...guest.progress]) {
    const seen = progress.get(rec.title_id)
    if (!seen) {
      progress.set(rec.title_id, rec)
      continue
    }
    const [older, newer] = seen.updated_at <= rec.updated_at ? [seen, rec] : [rec, seen]
    progress.set(rec.title_id, { ...newer, episodes: { ...older.episodes, ...newer.episodes } })
  }
  return {
    watchlist: [...watch.values()]
      .sort((a, b) => b.added_at.localeCompare(a.added_at))
      .slice(0, MAX_WATCHLIST),
    progress: [...progress.values()]
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, MAX_PROGRESS),
  }
}

/**
 * Guest → account merge (spec 8.2): the device's guest watchlist and progress join the current
 * profile's library. Idempotent per Idempotency-Key, so a retried request merges once.
 */
export function mergeGuest(
  key: string | null,
  body: { watchlist?: unknown; progress?: unknown },
): Library {
  if (!key) throw new MockError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header.')
  const guest: Library = {
    watchlist: Array.isArray(body.watchlist) ? body.watchlist.filter(isItem) : [],
    progress: Array.isArray(body.progress) ? body.progress.filter(isRecord) : [],
  }
  return change((db) => {
    const { profile } = requireProfile(db)
    const done = (db.merges[profile.id] ??= [])
    if (done.includes(key)) return libraryOf(db, profile.id)
    const merged = mergeLibraries(libraryOf(db, profile.id), guest)
    db.libraries[profile.id] = merged
    done.push(key)
    db.merges[profile.id] = done.slice(-50)
    return merged
  })
}

// ---- Account settings and management -------------------------------------------------------

export function defaultSettings(): AccountSettings {
  const on = (in_app: boolean, push: boolean, email: boolean) => ({ in_app, push, email })
  return {
    notifications: {
      party_invites: on(true, true, true),
      party_reminders: on(true, true, false),
      new_episodes: on(true, true, false),
      replies_mentions: on(true, true, false),
      // A requested film has arrived (D-092): asked for, so emailed too.
      requests: on(true, true, true),
      // Producers (P1): what the Studio decided about an application.
      studio: on(true, true, true),
      // Group posts (D-146): grouped in the bell; push and the email digest if asked for.
      groups: on(true, false, false),
      // Opt-in, email only (spec 10).
      weekly_picks: on(false, false, false),
    },
    quiet_hours: { enabled: false, start: '22:00', end: '07:00', timezone: 'Africa/Lagos' },
    privacy: {
      circle_mode: 'private',
      who_can_invite: 'following',
      party_requests: true,
      history_visibility: 'only_me',
    },
  }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** A user's settings, for rules in other mock modules (who can invite, in-app notifications). */
export function settingsOf(userId: string): AccountSettings {
  const stored = load().settings[userId]
  if (!stored) return defaultSettings()
  // Settings saved before Party requests (D-083) or film requests (D-092) existed take the
  // defaults for what they lack, as the API does.
  const defaults = defaultSettings()
  return {
    ...stored,
    notifications: { ...defaults.notifications, ...stored.notifications },
    privacy: { ...defaults.privacy, ...stored.privacy },
  }
}

/** The email preference centre (D-143) changes one channel for a user found by its link. */
export function setEmailChannel(
  userId: string,
  email: Partial<Record<NotificationCategory, boolean>>,
) {
  change((db) => {
    const current = settingsOf(userId)
    for (const [cat, on] of Object.entries(email)) {
      const c = cat as NotificationCategory
      if (current.notifications[c] && typeof on === 'boolean') current.notifications[c].email = on
    }
    db.settings[userId] = current
  })
}

/** Whether a mock account exists (the preference centre's link names one). */
export function accountEmail(userId: string): string | null {
  return load().users.find((u) => u.id === userId)?.email ?? null
}

// Other mock modules (social, community) keep their own state per user; they register here so
// a data export includes it and a deleted account takes it along.
type AccountHook = {
  exportFor: (userId: string) => Record<string, unknown>
  remove: (userId: string) => void
}
const hooks: AccountHook[] = []
export function registerAccountData(hook: AccountHook) {
  hooks.push(hook)
}

export function getSettings(): AccountSettings {
  const db = load()
  const { user } = requireUser(db)
  return db.settings[user.id] ?? defaultSettings()
}

export function putSettings(body: Record<string, unknown>): AccountSettings {
  const errors: Record<string, string> = {}
  const base = defaultSettings()
  const n = (body.notifications ?? {}) as Record<string, Record<string, unknown> | undefined>
  for (const cat of NOTIFICATION_CATEGORIES) {
    for (const ch of NOTIFICATION_CHANNELS) {
      const v = n[cat]?.[ch]
      if (typeof v === 'boolean') base.notifications[cat][ch] = v
    }
  }
  // Weekly picks is an email-only digest.
  base.notifications.weekly_picks.in_app = false
  base.notifications.weekly_picks.push = false
  const q = (body.quiet_hours ?? {}) as Record<string, unknown>
  if (typeof q.enabled === 'boolean') base.quiet_hours.enabled = q.enabled
  if (q.start !== undefined) {
    if (typeof q.start === 'string' && TIME_RE.test(q.start)) base.quiet_hours.start = q.start
    else errors.start = 'Use a time like 22:00.'
  }
  if (q.end !== undefined) {
    if (typeof q.end === 'string' && TIME_RE.test(q.end)) base.quiet_hours.end = q.end
    else errors.end = 'Use a time like 07:00.'
  }
  if (q.timezone !== undefined) {
    if (validTimezone(q.timezone)) base.quiet_hours.timezone = q.timezone
    else errors.timezone = 'Unknown time zone.'
  }
  const p = (body.privacy ?? {}) as Record<string, unknown>
  const pick = <T extends string>(v: unknown, list: readonly T[], field: string, fallback: T) => {
    if (v === undefined) return fallback
    if (list.includes(v as T)) return v as T
    errors[field] = 'Choose one of the options.'
    return fallback
  }
  base.privacy = {
    circle_mode: pick(p.circle_mode, ['private', 'anonymous', 'public'], 'circle_mode', 'private'),
    who_can_invite: pick(
      p.who_can_invite,
      ['everyone', 'following', 'nobody'],
      'who_can_invite',
      'following',
    ),
    party_requests: (() => {
      if (p.party_requests === undefined) return true
      if (typeof p.party_requests === 'boolean') return p.party_requests
      errors.party_requests = 'Choose on or off.'
      return true
    })(),
    history_visibility: pick(
      p.history_visibility,
      ['only_me', 'following'],
      'history_visibility',
      'only_me',
    ),
  }
  if (Object.keys(errors).length) throw validationError(errors)
  return change((db) => {
    const { user } = requireUser(db)
    db.settings[user.id] = base
    return base
  })
}

export async function changePassword(body: {
  current?: unknown
  password?: unknown
}): Promise<void> {
  const pw = checkPassword(body.password)
  if (pw) throw validationError({ password: pw })
  const db = load()
  const { user } = requireUser(db)
  if (!user.password) {
    throw new MockError(
      409,
      'NO_PASSWORD',
      'This account signs in with Google. Use “Forgot password” to add a password.',
    )
  }
  const ok =
    typeof body.current === 'string' &&
    (await hashPassword(body.current, user.password.salt)) === user.password.hash
  if (!ok) {
    throw new MockError(400, 'VALIDATION_ERROR', 'Your current password is not right.', [
      { loc: ['body', 'current'], msg: 'Your current password is not right.', type: 'value_error' },
    ])
  }
  const salt = randomToken()
  const hash = await hashPassword(String(body.password), salt)
  change((d) => {
    const u = d.users.find((x) => x.id === user.id)
    if (u) u.password = { salt, hash }
  })
}

/** The account's signed-in devices. The mock serves one browser, so it lists this one. */
export function listSessions(): DeviceSession[] {
  const db = load()
  requireUser(db)
  const s = db.session
  return s ? [{ id: s.id, label: s.label, created_at: s.created_at, current: true }] : []
}

export function signOutEverywhere(): void {
  change((db) => {
    requireUser(db)
    db.session = null
  })
}

export function exportData(): AccountExport {
  const db = load()
  const { user } = requireUser(db)
  const profiles = db.profiles[user.id] ?? []
  const records: Record<string, Record<string, unknown>[]> = {}
  const rest: Record<string, unknown> = {}
  for (const hook of hooks) {
    const { records: some, ...sections } = hook.exportFor(user.id)
    Object.assign(rest, sections)
    Object.assign(records, some as Record<string, Record<string, unknown>[]> | undefined)
  }
  return {
    exported_at: new Date().toISOString(),
    user: publicUser(user),
    profiles,
    libraries: Object.fromEntries(
      profiles.map((p) => [p.id, db.libraries[p.id] ?? { watchlist: [], progress: [] }]),
    ),
    settings: db.settings[user.id] ?? defaultSettings(),
    ...rest,
    // Every module's rows about the person, by the API's table names (D-134).
    records,
    withheld: {
      'users.password_hash': 'password (stored only as a hash)',
      'restriction_appeals.token_hash': 'appeal link token',
    },
  }
}

/** Sets the account to be deleted in 7 days and signs it out; the email's link keeps it. The
 * caller types the account's email (and password, when it has one) to confirm. */
export async function deleteAccount(body: {
  email?: unknown
  password?: unknown
}): Promise<{ delete_after: string }> {
  const db = load()
  const { user } = requireUser(db)
  if (normEmail(body.email) !== user.email) {
    throw validationError({ email: 'Type your account’s email to confirm.' })
  }
  if (user.password) {
    const ok =
      typeof body.password === 'string' &&
      (await hashPassword(body.password, user.password.salt)) === user.password.hash
    if (!ok) throw validationError({ password: 'Your password is not right.' })
  }
  const when = Date.now() + DELETION_GRACE_MS
  change((d) => {
    const u = d.users.find((x) => x.id === user.id)
    if (!u) return
    u.delete_after = when
    const token = issueToken(d, 'undelete', u.id)
    sendEmail(
      d,
      u.email,
      'Your Afterglow account will be deleted',
      `Hi ${u.display_name}, your account and everything in it will be deleted on ${day(when)}. Changed your mind? Keep your account with the link below.`,
      `/restore?token=${token}`,
    )
    d.session = null
  })
  return { delete_after: new Date(when).toISOString() }
}

/** Numeric age of a rating ("All" = 0, "13+" = 13). */
export function ratingAge(rating: string): number {
  const n = Number.parseInt(rating, 10)
  return Number.isFinite(n) ? n : 0
}

/** Kids profiles only see titles at or under their age limit. */
export function allowedFor(profile: Profile | null | undefined, ageRating: string): boolean {
  return !profile || profile.max_age === null || ratingAge(ageRating) <= profile.max_age
}

/** Studio's user list (staff checks happen in the studio mock): ids, names, emails. */
export function listAccountUsers(): Pick<User, 'id' | 'email' | 'display_name' | 'created_at'>[] {
  return load()
    .users.filter((u) => !u.delete_after)
    .map((u) => ({
      id: u.id,
      email: u.email,
      display_name: u.display_name,
      created_at: u.created_at,
    }))
}

/**
 * A password step-up (payout bank accounts, D-116): true when it is the signed-in account's
 * password, or when the account has none here (Google sign-in, or a live account the preview
 * only knows by its session).
 */
export async function passwordMatches(password: unknown): Promise<boolean> {
  const db = load()
  const c = current(db)
  const stored = c ? db.users.find((u) => u.id === c.user.id)?.password : undefined
  if (!stored) return true
  return typeof password === 'string' && (await hashPassword(password, stored.salt)) === stored.hash
}
