// Mock web push and email (Increment 12, D-142 to D-146), keeping the API's contract.
//
// - Push: the browser's real PushManager makes the subscription; the mock keeps the list of
//   subscribed browsers per account (no push is sent from the preview).
// - Email: the preference centre's link carries a mock token naming the account and scope.
//   The preview sends no email, so `/dev/email-link` hands one out for the signed-in viewer.
// - The Studio's email card shows a fixed day, to show what the real card reports.
import type {
  EmailPrefs,
  EmailQueueStatus,
  EmailStatus,
  NotificationCategory,
  PushConfig,
  PushSubscriptionInfo,
} from '../../lib/api/types.ts'
import { NOTIFICATION_CATEGORIES } from '../../lib/api/types.ts'
import { accountEmail, logout, setEmailChannel, settingsOf, viewer } from './accounts.ts'
import { MockError } from './errors.ts'
import { requireStudioRole } from './studio.ts'

const STORAGE_KEY = 'afterglow.mock.notify.v1'
// A real P-256 public key in the right form; the preview has no private half and sends nothing.
const MOCK_VAPID_PUBLIC =
  'BH7g5a23-Vox8a3MP8LsPXbbgwYYR8qnPNmuKafmzy8fbT2ZpcbFs1JM6SqECTyy_gk_LtNl84rFxlVaXswPzso'
const MAX_SUBSCRIPTIONS = 10
const EMAIL_CATEGORIES = NOTIFICATION_CATEGORIES

interface StoredSub extends Omit<PushSubscriptionInfo, 'this_browser'> {
  endpoint: string
}
interface Db {
  subs: Record<string, StoredSub[]>
  /** Accounts whose address bounced, with why (the preview starts with none). */
  suppressed: Record<string, string>
}

let memory: Db | null = null
const empty = (): Db => ({ subs: {}, suppressed: {} })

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
function change<T>(fn: (db: Db) => T): T {
  const db = load()
  const out = fn(db)
  const s = storage()
  if (s) s.setItem(STORAGE_KEY, JSON.stringify(db))
  else memory = db
  return out
}

/** Test helper. */
export function resetNotify() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

function me() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in first.')
  return v
}

// ---- Push -------------------------------------------------------------------------------------

export function pushConfig(): PushConfig {
  return { enabled: true, public_key: MOCK_VAPID_PUBLIC }
}

function view(subs: StoredSub[], endpoint: string | null): { items: PushSubscriptionInfo[] } {
  return {
    items: subs.map(({ endpoint: e, ...rest }) => ({ ...rest, this_browser: e === endpoint })),
  }
}

export function listPush(endpoint: string | null): { items: PushSubscriptionInfo[] } {
  const v = me()
  return view(load().subs[v.user.id] ?? [], endpoint)
}

function label(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iPhone'
      : /Mac OS X/.test(ua)
        ? 'Mac'
        : /Windows/.test(ua)
          ? 'Windows'
          : 'Linux'
  return `${browser} on ${os}`
}

export function subscribePush(body: Record<string, unknown>): { items: PushSubscriptionInfo[] } {
  const v = me()
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
  const keys = (body.keys ?? {}) as Record<string, unknown>
  if (!endpoint.startsWith('https://') || typeof keys.p256dh !== 'string' || !keys.auth) {
    throw new MockError(
      422,
      'PUSH_SUBSCRIPTION_INVALID',
      'This browser’s subscription is not valid.',
    )
  }
  return change((db) => {
    const list = (db.subs[v.user.id] ??= [])
    const found = list.find((s) => s.endpoint === endpoint)
    const dataSaverOk = body.data_saver_ok === true
    if (found) found.data_saver_ok = dataSaverOk
    else {
      list.push({
        id: `ps_${Math.random().toString(36).slice(2, 10)}`,
        endpoint,
        label: label(),
        data_saver_ok: dataSaverOk,
        created_at: new Date().toISOString(),
        last_sent_at: null,
      })
      while (list.length > MAX_SUBSCRIPTIONS) list.shift()
    }
    return view(list, endpoint)
  })
}

export function unsubscribePush(body: Record<string, unknown>): { items: PushSubscriptionInfo[] } {
  const v = me()
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
  return change((db) => {
    const list = (db.subs[v.user.id] ?? []).filter((s) => s.endpoint !== endpoint)
    db.subs[v.user.id] = list
    return view(list, null)
  })
}

export function removePush(id: string): { items: PushSubscriptionInfo[] } {
  const v = me()
  return change((db) => {
    const list = db.subs[v.user.id] ?? []
    if (!list.some((s) => s.id === id)) {
      throw new MockError(404, 'PUSH_SUBSCRIPTION_NOT_FOUND', 'That browser is not subscribed.')
    }
    db.subs[v.user.id] = list.filter((s) => s.id !== id)
    return view(db.subs[v.user.id] ?? [], null)
  })
}

// ---- Email links ------------------------------------------------------------------------------

const TOKEN_RE = /^mockemail\.([A-Za-z0-9_-]+)\.([a-z_]+)$/

function fromToken(token: string): { userId: string; scope: string; address: string } {
  const m = TOKEN_RE.exec(token)
  const address = m ? accountEmail(m[1]!) : null
  if (!m || !address) {
    throw new MockError(
      400,
      'TOKEN_INVALID',
      'This link isn’t valid. Open your email settings instead.',
    )
  }
  return { userId: m[1]!, scope: m[2]!, address }
}

function mask(address: string): string {
  const [local, domain] = address.split('@')
  return `${(local ?? '').slice(0, 1)}•••@${domain ?? ''}`
}

function prefsOf(userId: string, scope: string, address: string): EmailPrefs {
  const n = settingsOf(userId).notifications
  const email = Object.fromEntries(EMAIL_CATEGORIES.map((c) => [c, n[c].email]))
  return { scope, address: mask(address), email }
}

/** Mock only: the link a digest or category email would carry, for the signed-in viewer. */
export function devEmailLink(scope: string | null): { token: string } {
  const v = me()
  const s = scope && /^[a-z_]+$/.test(scope) ? scope : 'digest'
  return { token: `mockemail.${v.user.id}.${s}` }
}

export function emailPrefs(token: string | null): EmailPrefs {
  const { userId, scope, address } = fromToken(token ?? '')
  return prefsOf(userId, scope, address)
}

export function saveEmailPrefs(token: string | null, body: Record<string, unknown>): EmailPrefs {
  const { userId, scope, address } = fromToken(token ?? '')
  const email = (body.email ?? {}) as Record<string, unknown>
  const next: Partial<Record<NotificationCategory, boolean>> = {}
  for (const [k, v] of Object.entries(email)) {
    if (!(EMAIL_CATEGORIES as readonly string[]).includes(k) || typeof v !== 'boolean') {
      throw new MockError(422, 'VALIDATION_ERROR', `Unknown email category: ${k}.`)
    }
    next[k as NotificationCategory] = v
  }
  setEmailChannel(userId, next)
  return prefsOf(userId, scope, address)
}

export function unsubscribeEmail(token: string | null): { scope: string; unsubscribed: string[] } {
  const { userId, scope } = fromToken(token ?? '')
  const cats =
    scope === 'all' || scope === 'digest'
      ? [...EMAIL_CATEGORIES]
      : EMAIL_CATEGORIES.filter((c) => c === scope)
  setEmailChannel(userId, Object.fromEntries(cats.map((c) => [c, false])))
  return { scope, unsubscribed: cats }
}

// ---- Email status ----------------------------------------------------------------------------

const RESUMABLE = new Set(['spam', 'blocked', 'soft_bounce'])

export function emailStatus(): EmailStatus {
  const v = me()
  const reason = load().suppressed[v.user.id] ?? null
  return {
    address: v.user.email,
    state: reason ? 'suppressed' : 'delivering',
    reason,
    can_resume: !!reason && RESUMABLE.has(reason),
  }
}

export function resumeEmail(): EmailStatus {
  const v = me()
  const reason = load().suppressed[v.user.id]
  if (reason && !RESUMABLE.has(reason)) {
    throw new MockError(
      409,
      'EMAIL_ADDRESS_UNDELIVERABLE',
      'Mail to this address can’t be delivered. Change your email address instead.',
    )
  }
  change((db) => {
    delete db.suppressed[v.user.id]
  })
  return emailStatus()
}

/** Mock only: mark the viewer's address as bounced, to show the banner. */
export function devSuppress(reason: string | null): EmailStatus {
  const v = me()
  change((db) => {
    db.suppressed[v.user.id] = reason ?? 'spam'
  })
  return emailStatus()
}

export function studioEmail(): EmailQueueStatus {
  requireStudioRole('admin')
  const now = new Date()
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  return {
    day: now.toISOString().slice(0, 10),
    sent: 172,
    cap: 300,
    percent: 57,
    level: 'near',
    warn_percent: 80,
    bulk_left: 28,
    party_left: 90,
    resets_at: resets.toISOString(),
    held: 6,
    digest_people: 41,
    digest_items: 133,
    suppressed_today: 2,
  }
}

// ---- "This wasn't me" -------------------------------------------------------------------------

const NOT_ME_RE = /^mocknotme\.([A-Za-z0-9_-]+)$/

/** Mock only: the link a new-device email would carry, for the signed-in viewer. */
export function devNotMeLink(): { token: string } {
  return { token: `mocknotme.${me().user.id}` }
}

/** Signs the account out everywhere. The preview has no password reset to send. */
export function notMe(body: Record<string, unknown>): { signed_out: boolean; reset_sent: boolean } {
  const m = NOT_ME_RE.exec(typeof body.token === 'string' ? body.token : '')
  if (!m || !accountEmail(m[1]!)) {
    throw new MockError(400, 'TOKEN_INVALID', 'This link is not valid any more.')
  }
  if (viewer()?.user.id === m[1]) logout()
  change((db) => {
    delete db.subs[m[1]!]
  })
  return { signed_out: true, reset_sent: false }
}
