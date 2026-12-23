// Mock accounts "server" (spec 8.1, 8.2, 13): users, sessions, profiles, email tokens, a preview
// outbox, and each profile's library. The mock runs in-process in the browser (D-028), so its
// state persists in this browser's localStorage; on the server (SSR) every caller is a guest.
// The real API (Increment 4) uses Argon2, httpOnly cookies, CSRF protection and real email; the
// rules below (validation, lockout, no account enumeration, idempotent merge) carry over.
import type {
  AvatarKey,
  DataModeSetting,
  Library,
  Profile,
  ProfilePreferences,
  ProgressRecord,
  SessionInfo,
  User,
  WatchlistItem,
} from '../../lib/api/types.ts'
import { AVATARS } from '../../lib/api/types.ts'
import { MockError } from './errors.ts'

const STORAGE_KEY = 'afterglow:mock-api:v1'
const MAX_PROFILES = 5
const MAX_WATCHLIST = 500
const MAX_PROGRESS = 100
const LOCKOUT_FAILURES = 5
const LOCKOUT_WINDOW_MS = 15 * 60_000
const VERIFY_TTL_MS = 24 * 60 * 60_000
const RESET_TTL_MS = 60 * 60_000
export const KIDS_MAX_AGE = 10

interface StoredUser extends User {
  password: { salt: string; hash: string } | null
}

interface Token {
  token: string
  kind: 'verify' | 'reset'
  user_id: string
  expires: number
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
  session: { user_id: string; profile_id: string | null } | null
  tokens: Token[]
  outbox: MockEmail[]
  libraries: Record<string, Library>
  /** Idempotency keys of guest merges already applied, per profile. */
  merges: Record<string, string[]>
  failures: Record<string, number[]>
}

const empty = (): Db => ({
  users: [],
  profiles: {},
  session: null,
  tokens: [],
  outbox: [],
  libraries: {},
  merges: {},
  failures: {},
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
    expires: Date.now() + (kind === 'verify' ? VERIFY_TTL_MS : RESET_TTL_MS),
  })
  return token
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

function startSession(db: Db, user: StoredUser) {
  const profiles = db.profiles[user.id] ?? []
  // With one profile there is nobody to ask "Who's watching?".
  db.session = {
    user_id: user.id,
    profile_id: profiles.length === 1 ? (profiles[0]?.id ?? null) : null,
  }
}

function current(db: Db): { user: StoredUser; profile: Profile | null } | null {
  if (!db.session) return null
  const user = db.users.find((u) => u.id === db.session?.user_id)
  if (!user) return null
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
  const c = current(load())
  return c ? { user: publicUser(c.user), profile: c.profile } : null
}

export async function signup(body: {
  email?: unknown
  password?: unknown
  display_name?: unknown
}): Promise<SessionInfo> {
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
    if (db.users.some((u) => u.email === email)) {
      throw new MockError(
        409,
        'EMAIL_TAKEN',
        'An account with this email already exists. Sign in instead.',
      )
    }
    const user: StoredUser = {
      id: id('usr'),
      email,
      display_name: name,
      email_verified: false,
      providers: ['password'],
      created_at: new Date().toISOString(),
      password: { salt, hash },
    }
    db.users.push(user)
    db.profiles[user.id] = [newProfile(name)]
    sendVerification(db, user)
    startSession(db, user)
  })
  return sessionInfo()
}

export async function login(body: { email?: unknown; password?: unknown }): Promise<SessionInfo> {
  const email = normEmail(body.email)
  const db = load()
  const now = Date.now()
  const recent = (db.failures[email] ?? []).filter((t) => now - t < LOCKOUT_WINDOW_MS)
  if (recent.length >= LOCKOUT_FAILURES) {
    throw new MockError(
      429,
      'RATE_LIMITED',
      'Too many attempts. Wait 15 minutes or reset your password.',
    )
  }
  const user = db.users.find((u) => u.email === email)
  const ok =
    user?.password &&
    typeof body.password === 'string' &&
    (await hashPassword(body.password, user.password.salt)) === user.password.hash
  if (!user || !ok) {
    change((d) => {
      d.failures[email] = [...recent, now]
    })
    // Same answer whether or not the account exists (no enumeration).
    throw new MockError(401, 'INVALID_CREDENTIALS', 'That email and password do not match.')
  }
  change((d) => {
    delete d.failures[email]
    const u = d.users.find((x) => x.id === user.id)
    if (u) startSession(d, u)
  })
  return sessionInfo()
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
    let user = db.users.find((u) => u.email === email)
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

export function verifyEmail(body: { token?: unknown }): SessionInfo {
  change((db) => {
    const user = takeToken(db, 'verify', body.token)
    user.email_verified = true
  })
  return sessionInfo()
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
    // A reset signs out every session (here: the device's one), and clears any lockout.
    db.session = null
    delete db.failures[user.email]
  })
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

/** Numeric age of a rating ("All" = 0, "13+" = 13). */
export function ratingAge(rating: string): number {
  const n = Number.parseInt(rating, 10)
  return Number.isFinite(n) ? n : 0
}

/** Kids profiles only see titles at or under their age limit. */
export function allowedFor(profile: Profile | null | undefined, ageRating: string): boolean {
  return !profile || profile.max_age === null || ratingAge(ageRating) <= profile.max_age
}
