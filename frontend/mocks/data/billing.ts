// Monetisation for the preview (P2, D-107 to D-113), with the API's rules: VAT inside every
// price, Premium by the month or year (renewing by card, one period by transfer or USSD), a
// ticket per premiere, seats a party host buys, refunds by editors, and house ads for the free
// tier only. No money moves here: the preview's checkout page asks "pay or decline" and the
// payment settles when the browser comes back, as the webhook would make it in the real app.
import type {
  AdDay,
  AdEvent,
  AdIn,
  BillingMe,
  BillingOffers,
  BillingPayment,
  BillingSubscription,
  Checkout,
  HouseAd,
  Premiere,
  PremiereAccess,
  PremiereTicket,
  RefundOut,
  StudioAd,
  StudioPayment,
  StudioPayments,
} from '@/lib/api/types'

import { registerAccountData, viewer } from './accounts'
import { findTitle } from './catalogue'
import { MockError } from './errors'
import { getParty } from './social'
import { requireStudioRole } from './studio'

const STORAGE_KEY = 'afterglow-mock-billing'
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
export const VAT_BP = 750
const PRICES = { monthly: 150_000, yearly: 1_500_000 } as const
const DAYS = { monthly: 30, yearly: 365 } as const
const GRACE_DAYS = 3
const PREROLL_GAP_MS = 30 * 60 * 1000

interface PaymentRecord extends BillingPayment {
  user_id: string
  email: string
  account: string
  idempotency_key: string
  interval: 'monthly' | 'yearly' | null
  renews: boolean
  title_id: string | null
  party_id: string | null
  seats: number
  refunds: RefundOut[]
}
interface SubscriptionRecord extends BillingSubscription {
  user_id: string
}
interface TicketRecord extends PremiereTicket {
  user_id: string
  title_id: string
  payment_id: string | null
  pack_id: string | null
  revoked: boolean
}
interface PackRecord {
  id: string
  party_id: string
  title_id: string
  payment_id: string
  seats: number
}
interface PremiereRecord extends Omit<Premiere, 'vat_kobo' | 'state'> {
  title_id: string
}
interface AdRecord extends StudioAd {
  stats: Record<string, Omit<AdDay, 'day'>>
}
interface Stored {
  payments: PaymentRecord[]
  subscriptions: SubscriptionRecord[]
  tickets: TicketRecord[]
  packs: PackRecord[]
  premieres: PremiereRecord[]
  ads: AdRecord[]
  last_preroll: Record<string, number>
  counted: string[]
  seeded: boolean
}

const empty = (): Stored => ({
  payments: [],
  subscriptions: [],
  tickets: [],
  packs: [],
  premieres: [],
  ads: [],
  last_preroll: {},
  counted: [],
  seeded: false,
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
  if (!db.seeded) seed(db)
  return db
}
function save(db: Stored) {
  const s = storage()
  if (!s) {
    memory = db
    return
  }
  s.setItem(STORAGE_KEY, JSON.stringify(db))
}

/** Test helper: forget every payment, ticket, premiere and ad. */
export function resetBilling() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

let clock: () => number = () => Date.now()
export function setBillingClock(fn: (() => number) | null) {
  clock = fn ?? (() => Date.now())
}
const iso = (ms: number) => new Date(ms).toISOString()
const hex = (n: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/** The VAT inside an amount: integer half-up, as the API (prices.split). */
/** ₦1,234.50 from kobo, as the API words its messages. */
const naira = (kobo: number) =>
  `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function vatOf(amount: number, bp = VAT_BP): number {
  const d = 10_000 + bp
  return Math.floor((2 * amount * bp + d) / (2 * d))
}

// One house banner, so the free tier's slot shows in the preview. The pre-roll ships paused:
// Studio switches it on. Both are Afterglow's own promotion, with original art.
function seed(db: Stored) {
  db.seeded = true
  const now = clock()
  const base = {
    headline: 'No ads, 1080p and downloads with Premium',
    click_url: null,
    starts_at: null,
    ends_at: null,
    weight: 1,
    territories: [],
    image_status: 'ready' as const,
    image_error: '',
    stats: {},
  }
  db.ads.push(
    {
      ...base,
      id: 'ad_0000000000000001',
      placement: 'banner',
      name: 'Premium banner',
      sponsor: 'Afterglow',
      status: 'active',
      seconds: 6,
      skip_after: 0,
      images: artImages('banner'),
      last_30_days: zeroTotals(),
    },
    {
      ...base,
      id: 'ad_0000000000000002',
      placement: 'preroll',
      name: 'Premium pre-roll',
      sponsor: 'Afterglow',
      status: 'paused',
      seconds: 6,
      skip_after: 3,
      images: artImages('preroll'),
      last_30_days: zeroTotals(),
    },
  )
  void now
}

const zeroTotals = () => ({ impressions: 0, clicks: 0, skips: 0, completes: 0 })
// The preview has no image pipeline: ad pictures are a title's generated (original) backdrop.
function artImages(placement: 'preroll' | 'banner'): Record<string, string> {
  const art = '/art/okada-kings/backdrop'
  return placement === 'preroll'
    ? { '1280': `${art}-1280.webp`, '640': `${art}-640.webp` }
    : { '1200': `${art}-1280.webp`, '600': `${art}-640.webp` }
}

function signedIn() {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in first.')
  return v
}

function liveSub(db: Stored, userId: string, now: number): SubscriptionRecord | null {
  for (const s of db.subscriptions) {
    if (s.user_id !== userId || s.status === 'ended') continue
    const until = Math.max(Date.parse(s.current_period_end), Date.parse(s.grace_until ?? '0'))
    if (until > now) return s
    s.status = 'ended'
  }
  return null
}

/** What this viewer gets (D-109): Premium plays to 1080p with no ads; kids never see ads. */
export function entitlements(): { premium: boolean; ads: boolean; max_height: number } {
  const v = viewer()
  const premium = v ? liveSub(load(), v.user.id, clock()) !== null : false
  return {
    premium,
    ads: !premium && !v?.profile?.kids,
    max_height: premium ? 1080 : 720,
  }
}

export function offers(): BillingOffers {
  return {
    available: true,
    currency: 'NGN',
    vat_rate_pct: VAT_BP / 100,
    prices_include_vat: true,
    premium: (['monthly', 'yearly'] as const).map((interval) => ({
      interval,
      price_kobo: PRICES[interval],
      vat_kobo: vatOf(PRICES[interval]),
      days: DAYS[interval],
    })),
    renewing_channels: ['card'],
    one_period_channels: ['card', 'bank_transfer', 'ussd'],
    benefits: ['No ads', 'HD up to 1080p', 'Downloads, when they arrive'],
    free_max_height: 720,
    premium_max_height: 1080,
    grace_days: GRACE_DAYS,
  }
}

function premiereState(p: PremiereRecord, now: number): Premiere['state'] {
  if (now < Date.parse(p.starts_at)) return 'upcoming'
  return now < Date.parse(p.ends_at) ? 'live' : 'over'
}
function premiereOut(p: PremiereRecord, now: number): Premiere {
  return {
    starts_at: p.starts_at,
    ends_at: p.ends_at,
    price_kobo: p.price_kobo,
    vat_kobo: vatOf(p.price_kobo),
    access_hours: p.access_hours,
    state: premiereState(p, now),
  }
}

function heldTicket(db: Stored, userId: string, titleId: string, now: number) {
  return (
    db.tickets.find(
      (t) =>
        t.user_id === userId &&
        t.title_id === titleId &&
        !t.revoked &&
        Date.parse(t.ends_at) > now &&
        Date.parse(t.starts_at) <= now,
    ) ?? null
  )
}

function seatsLeft(db: Stored, partyId: string, titleId: string): number {
  const bought = db.packs
    .filter((p) => p.party_id === partyId && p.title_id === titleId)
    .reduce((n, p) => n + p.seats, 0)
  const taken = db.tickets.filter(
    (t) =>
      !t.revoked && t.pack_id && db.packs.some((p) => p.id === t.pack_id && p.party_id === partyId),
  ).length
  return bought - taken
}

const publicTicket = (t: TicketRecord): PremiereTicket => ({
  title: t.title,
  title_slug: t.title_slug,
  source: t.source,
  starts_at: t.starts_at,
  ends_at: t.ends_at,
})

function partyRole(partyId: string): string | null {
  try {
    return getParty(partyId).role
  } catch {
    return null
  }
}

/** The premiere gate of playback (D-112): a ticket, or a party seat the host bought. */
/** Refuses playback the premiere doesn't allow; true when a live premiere let this viewer in. */
export function premiereGate(titleId: string, partyId: string | null): boolean {
  const db = load()
  const p = db.premieres.find((x) => x.title_id === titleId)
  if (!p) return false
  const now = clock()
  const state = premiereState(p, now)
  if (state === 'over') return false
  if (state === 'upcoming') {
    throw new MockError(403, 'PREMIERE_NOT_STARTED', 'This premiere hasn’t opened yet.', {
      starts_at: p.starts_at,
    })
  }
  const v = viewer()
  const need = () =>
    new MockError(403, 'PREMIERE_TICKET_REQUIRED', 'You need a ticket to watch this premiere.')
  if (!v) throw need()
  if (heldTicket(db, v.user.id, titleId, now)) return true
  const role = partyId ? partyRole(partyId) : null
  if (!partyId || (role !== 'host' && role !== 'member')) throw need()
  const pack = db.packs.find(
    (pk) =>
      pk.party_id === partyId &&
      pk.title_id === titleId &&
      db.tickets.filter((t) => t.pack_id === pk.id && !t.revoked).length < pk.seats,
  )
  if (!pack) throw need()
  const title = findTitle(titleId)
  db.tickets.push({
    user_id: v.user.id,
    title_id: titleId,
    title: title?.title ?? titleId,
    title_slug: title?.slug ?? titleId,
    source: 'party',
    starts_at: iso(now),
    ends_at: iso(Math.min(now + p.access_hours * HOUR, Date.parse(p.ends_at))),
    payment_id: pack.payment_id,
    pack_id: pack.id,
    revoked: false,
  })
  save(db)
  return true
}

export function premiereAccess(key: string, partyId: string | null): PremiereAccess {
  const title = findTitle(key)
  if (!title) throw new MockError(404, 'TITLE_NOT_FOUND', 'We could not find that title.')
  const db = load()
  const now = clock()
  const p = db.premieres.find((x) => x.title_id === title.id)
  const v = viewer()
  const ticket = v && p ? heldTicket(db, v.user.id, title.id, now) : null
  const live = p ? premiereState(p, now) === 'live' : false
  return {
    premiere: p ? premiereOut(p, now) : null,
    needs_ticket: live && !ticket,
    ticket: ticket ? publicTicket(ticket) : null,
    can_buy: live && !ticket && v !== null && !v.profile?.kids,
    party_seats_left: partyId && p ? seatsLeft(db, partyId, title.id) : null,
    reason: !v && live ? 'Sign in to buy a ticket.' : null,
  }
}

export function checkout(body: Record<string, unknown>, key: string | null): Checkout {
  const v = signedIn()
  if (!key) {
    throw new MockError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header.')
  }
  if (!v.user.email_verified) {
    throw new MockError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email before paying.')
  }
  const db = load()
  const now = clock()
  const again = db.payments.find((p) => p.user_id === v.user.id && p.idempotency_key === key)
  if (again) return checkoutOut(again)
  const item = String(body.item ?? '')
  let amount: number
  let purpose: PaymentRecord['purpose']
  let interval: PaymentRecord['interval'] = null
  let titleId: string | null = null
  let partyId: string | null = null
  let seats = 0
  let label: string
  const renew = body.renew !== false
  if (item === 'premium_monthly' || item === 'premium_yearly') {
    interval = item === 'premium_monthly' ? 'monthly' : 'yearly'
    const sub = liveSub(db, v.user.id, now)
    if (sub && sub.renews && sub.status === 'active') {
      throw new MockError(409, 'ALREADY_PREMIUM', 'You already have Premium, renewing by card.')
    }
    amount = PRICES[interval]
    purpose = 'premium'
    label = `Premium, ${interval === 'monthly' ? '1 month' : '1 year'}${renew ? ', renewing' : ''}`
  } else if (item === 'ticket' || item === 'party_tickets') {
    const title = findTitle(String(body.title ?? ''))
    const p = title && db.premieres.find((x) => x.title_id === title.id)
    if (!title || !p || premiereState(p, now) !== 'live') {
      throw new MockError(409, 'PREMIERE_NOT_ON_SALE', 'Tickets for this title are not on sale.')
    }
    if (v.profile?.kids) {
      throw new MockError(403, 'KIDS_PROFILE', 'Kids profiles can’t buy tickets.')
    }
    titleId = title.id
    if (item === 'ticket') {
      if (heldTicket(db, v.user.id, title.id, now)) {
        throw new MockError(409, 'TICKET_HELD', 'You already have a ticket for this premiere.')
      }
      seats = 1
      purpose = 'ticket'
      label = `Premiere ticket: ${title.title}`
    } else {
      partyId = String(body.party_id ?? '')
      if (partyRole(partyId) !== 'host') {
        throw new MockError(404, 'PARTY_NOT_FOUND', 'Only the party’s host buys seats for it.')
      }
      seats = Number(body.seats)
      if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
        throw new MockError(422, 'VALIDATION_ERROR', 'Choose 1 to 50 seats.')
      }
      purpose = 'party_tickets'
      label = `${seats} premiere ${seats === 1 ? 'seat' : 'seats'}: ${title.title}`
    }
    amount = p.price_kobo * seats
  } else {
    throw new MockError(422, 'VALIDATION_ERROR', 'Choose what to buy.')
  }
  const reference = `AG${hex(10)}`
  const record: PaymentRecord = {
    id: `pay_${hex(8)}`,
    reference,
    purpose,
    item: label,
    status: 'pending',
    amount_kobo: amount,
    vat_kobo: vatOf(amount),
    vat_rate_pct: VAT_BP / 100,
    channel: null,
    title_slug: titleId ? (findTitle(titleId)?.slug ?? null) : null,
    created_at: iso(now),
    paid_at: null,
    refund_state: 'none',
    refunded_kobo: 0,
    user_id: v.user.id,
    email: v.user.email,
    account: v.user.display_name,
    idempotency_key: key,
    interval,
    renews: interval !== null && renew,
    title_id: titleId,
    party_id: partyId,
    seats,
    refunds: [],
  }
  db.payments.push(record)
  save(db)
  return checkoutOut(record)
}

function checkoutOut(p: PaymentRecord): Checkout {
  return {
    reference: p.reference,
    // The preview's own checkout page stands in for Paystack's.
    authorization_url: `/billing/return?reference=${encodeURIComponent(p.reference)}&preview=1`,
    amount_kobo: p.amount_kobo,
    vat_kobo: p.vat_kobo,
    status: p.status,
  }
}

const out = (p: PaymentRecord): BillingPayment => ({
  id: p.id,
  reference: p.reference,
  purpose: p.purpose,
  item: p.item,
  status: p.status,
  amount_kobo: p.amount_kobo,
  vat_kobo: p.vat_kobo,
  vat_rate_pct: p.vat_rate_pct,
  channel: p.channel,
  title_slug: p.title_slug,
  created_at: p.created_at,
  paid_at: p.paid_at,
  refund_state: p.refund_state,
  refunded_kobo: p.refunded_kobo,
})

/** The browser is back from (preview) checkout; `outcome` is what the person chose there. */
export function verify(reference: string, outcome: 'success' | 'failed' | null, channel = 'card') {
  const v = signedIn()
  const db = load()
  const p = db.payments.find((x) => x.reference === reference && x.user_id === v.user.id)
  if (!p) throw new MockError(404, 'PAYMENT_NOT_FOUND', 'We could not find that payment.')
  if (p.status === 'pending' && outcome) {
    const now = clock()
    if (outcome === 'failed') p.status = 'failed'
    else {
      p.status = 'success'
      p.paid_at = iso(now)
      p.channel = p.renews ? 'card' : channel
      fulfil(db, p, now)
    }
    save(db)
  }
  return out(p)
}

function fulfil(db: Stored, p: PaymentRecord, now: number) {
  if (p.interval) {
    const current = liveSub(db, p.user_id, now)
    const from = current ? Math.max(Date.parse(current.current_period_end), now) : now
    if (current) current.status = 'ended'
    db.subscriptions.push({
      user_id: p.user_id,
      status: p.renews ? 'active' : 'non_renewing',
      interval: p.interval,
      renews: p.renews,
      price_kobo: p.amount_kobo,
      current_period_end: iso(from + DAYS[p.interval] * DAY),
      grace_until: null,
      cancelled_at: null,
    })
    return
  }
  const premiere = db.premieres.find((x) => x.title_id === p.title_id)
  const title = p.title_id ? findTitle(p.title_id) : null
  if (!premiere || !title) return
  if (p.purpose === 'ticket') {
    db.tickets.push({
      user_id: p.user_id,
      title_id: title.id,
      title: title.title,
      title_slug: title.slug,
      source: 'purchase',
      starts_at: iso(now),
      ends_at: iso(Math.min(now + premiere.access_hours * HOUR, Date.parse(premiere.ends_at))),
      payment_id: p.id,
      pack_id: null,
      revoked: false,
    })
  } else if (p.party_id) {
    db.packs.push({
      id: `pack_${hex(6)}`,
      party_id: p.party_id,
      title_id: title.id,
      payment_id: p.id,
      seats: p.seats,
    })
  }
}

export function me(): BillingMe {
  const v = signedIn()
  const db = load()
  const now = clock()
  const sub = liveSub(db, v.user.id, now)
  save(db)
  const ent = entitlements()
  return {
    premium: ent.premium,
    ads: ent.ads,
    max_height: ent.max_height,
    downloads: ent.premium,
    subscription: sub ? stripUser(sub) : null,
    tickets: db.tickets
      .filter((t) => t.user_id === v.user.id && !t.revoked && Date.parse(t.ends_at) > now)
      .map(publicTicket),
    payments: db.payments
      .filter((p) => p.user_id === v.user.id && p.status !== 'pending')
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(out),
  }
}

function stripUser(s: SubscriptionRecord): BillingSubscription {
  const { user_id: _user, ...rest } = s
  void _user
  return rest
}

export function cancel(): BillingSubscription {
  const v = signedIn()
  const db = load()
  const sub = liveSub(db, v.user.id, clock())
  if (!sub) throw new MockError(404, 'NO_SUBSCRIPTION', 'You don’t have Premium to cancel.')
  if (sub.renews) {
    sub.renews = false
    sub.status = 'non_renewing'
    sub.cancelled_at = iso(clock())
  }
  save(db)
  return stripUser(sub)
}

// ---- Studio ---------------------------------------------------------------------------------

function studioPayment(db: Stored, p: PaymentRecord): StudioPayment {
  const held = p.refunds.filter((r) => r.status !== 'failed').reduce((n, r) => n + r.amount_kobo, 0)
  return {
    ...out(p),
    account: p.account,
    email: p.email,
    refundable_kobo: p.status === 'success' ? p.amount_kobo - held : 0,
    refunds: p.refunds,
  }
  void db
}

export function studioPayments(q: {
  status?: string
  purpose?: string
  q?: string
}): StudioPayments {
  requireStudioRole('editor')
  const db = load()
  const text = (q.q ?? '').toLowerCase()
  const items = db.payments
    .filter((p) => !q.status || p.status === q.status)
    .filter((p) => !q.purpose || p.purpose === q.purpose)
    .filter((p) => !text || p.reference.toLowerCase().includes(text) || p.email.includes(text))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const paid = items.filter((p) => p.status === 'success')
  return {
    items: items.map((p) => studioPayment(db, p)),
    next_cursor: null,
    totals: {
      gross_kobo: paid.reduce((n, p) => n + p.amount_kobo, 0),
      vat_kobo: paid.reduce((n, p) => n + p.vat_kobo, 0),
      net_kobo: paid.reduce((n, p) => n + p.amount_kobo - p.vat_kobo, 0),
      refunded_kobo: paid.reduce((n, p) => n + p.refunded_kobo, 0),
    },
  }
}

/** A refund settles at once in the preview (Paystack takes a while in the real app). */
export function refund(id: string, body: Record<string, unknown>): RefundOut {
  requireStudioRole('editor', 'billing.refund_requested', id)
  const db = load()
  const p = db.payments.find((x) => x.id === id)
  if (!p) throw new MockError(404, 'PAYMENT_NOT_FOUND', 'We could not find that payment.')
  const reason = String(body.reason ?? '').trim()
  if (reason.length < 3) throw new MockError(422, 'VALIDATION_ERROR', 'Give a reason.')
  if (p.status !== 'success') {
    throw new MockError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only completed payments can be refunded.')
  }
  const left = studioPayment(db, p).refundable_kobo
  const amount = body.amount_kobo == null ? left : Number(body.amount_kobo)
  if (!Number.isInteger(amount) || amount < 100) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Refunds are at least ₦1.')
  }
  if (amount > left) {
    throw new MockError(409, 'REFUND_TOO_LARGE', `At most ${naira(left)} can be refunded.`)
  }
  const now = clock()
  const r: RefundOut = {
    id: `rf_${hex(6)}`,
    amount_kobo: amount,
    status: 'processed',
    reason,
    // As on the API, ending what it bought is the default.
    end_access: body.end_access !== false,
    created_at: iso(now),
    processed_at: iso(now),
  }
  p.refunds.push(r)
  p.refunded_kobo += amount
  p.refund_state = p.refunded_kobo >= p.amount_kobo ? 'full' : 'partial'
  if (r.end_access) {
    for (const t of db.tickets) if (t.payment_id === p.id) t.revoked = true
    db.packs = db.packs.filter((pk) => pk.payment_id !== p.id)
    if (p.interval) {
      const sub = liveSub(db, p.user_id, now)
      if (sub) {
        sub.status = 'ended'
        sub.current_period_end = iso(now)
      }
    }
  }
  save(db)
  return r
}

export function studioPremiere(titleId: string): Premiere | null {
  requireStudioRole('editor')
  const p = load().premieres.find((x) => x.title_id === titleId)
  return p ? premiereOut(p, clock()) : null
}

export function setPremiere(titleId: string, body: Record<string, unknown>): Premiere {
  requireStudioRole('editor', 'premiere.set', titleId)
  if (!findTitle(titleId)) throw new MockError(404, 'TITLE_NOT_FOUND', 'No such title.')
  const starts = Date.parse(String(body.starts_at ?? ''))
  const ends = Date.parse(String(body.ends_at ?? ''))
  const price = Number(body.price_kobo)
  const hours = Number(body.access_hours)
  const now = clock()
  if (!Number.isFinite(starts) || !Number.isFinite(ends) || ends <= starts || ends <= now) {
    throw new MockError(422, 'VALIDATION_ERROR', 'The premiere must end after it starts, later.')
  }
  if (!Number.isInteger(price) || price < 10_000) {
    throw new MockError(422, 'VALIDATION_ERROR', 'A ticket costs at least ₦100.')
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > 336) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Tickets last 1 to 336 hours.')
  }
  const db = load()
  const sold = db.tickets.some((t) => t.title_id === titleId && t.source === 'purchase')
  const old = db.premieres.find((x) => x.title_id === titleId)
  if (
    old &&
    sold &&
    (ends < Date.parse(old.ends_at) ||
      hours < old.access_hours ||
      starts > Date.parse(old.starts_at))
  ) {
    throw new MockError(409, 'PREMIERE_HAS_TICKETS', 'Tickets are sold: the window can only grow.')
  }
  db.premieres = db.premieres.filter((x) => x.title_id !== titleId)
  const rec = {
    title_id: titleId,
    starts_at: iso(starts),
    ends_at: iso(ends),
    price_kobo: price,
    access_hours: hours,
  }
  db.premieres.push(rec)
  save(db)
  return premiereOut(rec, now)
}

export function removePremiere(titleId: string): void {
  requireStudioRole('editor', 'premiere.removed', titleId)
  const db = load()
  if (db.tickets.some((t) => t.title_id === titleId && t.source === 'purchase' && !t.revoked)) {
    throw new MockError(409, 'PREMIERE_HAS_TICKETS', 'Tickets are sold: refund them first.')
  }
  db.premieres = db.premieres.filter((x) => x.title_id !== titleId)
  save(db)
}

// ---- Ads ------------------------------------------------------------------------------------

function totals(a: AdRecord, now: number) {
  const since = new Date(now - 30 * DAY).toISOString().slice(0, 10)
  const t = zeroTotals()
  for (const [day, s] of Object.entries(a.stats)) {
    if (day < since) continue
    t.impressions += s.impressions
    t.clicks += s.clicks
    t.skips += s.skips
    t.completes += s.completes
  }
  return t
}
function studioAd(a: AdRecord, now: number): StudioAd {
  const { stats: _stats, ...rest } = a
  void _stats
  return { ...rest, last_30_days: totals(a, now) }
}

function choose(placement: 'preroll' | 'banner'): HouseAd | null {
  const db = load()
  const now = clock()
  const pool = db.ads.filter(
    (a) =>
      a.placement === placement &&
      a.status === 'active' &&
      a.image_status === 'ready' &&
      (!a.starts_at || Date.parse(a.starts_at) <= now) &&
      (!a.ends_at || Date.parse(a.ends_at) > now) &&
      (a.territories.length === 0 || a.territories.includes('NG')),
  )
  if (pool.length === 0) return null
  let pick = Math.random() * pool.reduce((n, a) => n + a.weight, 0)
  const ad = pool.find((a) => (pick -= a.weight) < 0) ?? pool[0]!
  return {
    id: ad.id,
    placement: ad.placement,
    sponsor: ad.sponsor,
    headline: ad.headline,
    click_url: ad.click_url,
    images: ad.images,
    seconds: ad.seconds,
    skip_after: ad.skip_after,
    token: `${ad.id}.${placement}.${hex(6)}`,
  }
}

export function banner(): HouseAd | null {
  return entitlements().ads ? choose('banner') : null
}

/** A pre-roll for a start from the beginning, outside parties, at most every 30 minutes. */
export function preroll(subject: string): HouseAd | null {
  if (!entitlements().ads) return null
  const db = load()
  const now = clock()
  if (now - (db.last_preroll[subject] ?? 0) < PREROLL_GAP_MS) return null
  const ad = choose('preroll')
  if (ad) {
    db.last_preroll[subject] = now
    save(db)
  }
  return ad
}

export function adEvent(token: string, event: AdEvent): void {
  const db = load()
  const ad = db.ads.find((a) => token.startsWith(`${a.id}.`))
  const key = `${token}:${event}`
  if (!ad || db.counted.includes(key)) return
  db.counted.push(key)
  const day = new Date(clock()).toISOString().slice(0, 10)
  const s = (ad.stats[day] ??= zeroTotals())
  const field = {
    impression: 'impressions',
    click: 'clicks',
    skip: 'skips',
    complete: 'completes',
  }[event] as keyof typeof s
  s[field] += 1
  save(db)
}

export function studioAds(): StudioAd[] {
  requireStudioRole('editor')
  const now = clock()
  return load().ads.map((a) => studioAd(a, now))
}

function adFields(body: Record<string, unknown>, into: Partial<AdRecord>) {
  for (const k of ['name', 'sponsor', 'headline'] as const) {
    if (body[k] !== undefined) into[k] = String(body[k]).slice(0, 90)
  }
  if (body.click_url !== undefined) {
    const url = body.click_url ? String(body.click_url) : null
    if (url && !url.startsWith('https://')) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Use an https:// link.')
    }
    into.click_url = url
  }
  for (const k of ['weight', 'seconds', 'skip_after'] as const) {
    if (body[k] !== undefined) into[k] = Number(body[k])
  }
  for (const k of ['starts_at', 'ends_at'] as const) {
    if (body[k] !== undefined) into[k] = body[k] ? String(body[k]) : null
  }
  if (Array.isArray(body.territories)) into.territories = body.territories.map(String)
}

function checkAd(a: AdRecord) {
  if (a.name.trim().length < 2 || a.sponsor.trim().length < 2) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Give the ad a name and its sponsor.')
  }
  if (
    a.seconds < 3 ||
    a.seconds > 15 ||
    a.skip_after < 0 ||
    a.skip_after > Math.min(5, a.seconds)
  ) {
    throw new MockError(422, 'VALIDATION_ERROR', 'An ad runs 3 to 15 s, skippable within 5 s.')
  }
}

export function createAd(body: Record<string, unknown>): StudioAd {
  requireStudioRole('editor', 'ad.created')
  const placement = body.placement === 'preroll' ? 'preroll' : 'banner'
  const ad: AdRecord = {
    id: `ad_${hex(8)}`,
    placement,
    name: '',
    sponsor: '',
    headline: '',
    click_url: null,
    starts_at: null,
    ends_at: null,
    weight: 1,
    seconds: 6,
    skip_after: 3,
    territories: [],
    status: 'draft',
    image_status: 'none',
    image_error: '',
    images: {},
    last_30_days: zeroTotals(),
    stats: {},
  }
  adFields(body as Partial<AdIn> & Record<string, unknown>, ad)
  checkAd(ad)
  const db = load()
  db.ads.unshift(ad)
  save(db)
  return studioAd(ad, clock())
}

export function updateAd(id: string, body: Record<string, unknown>): StudioAd {
  requireStudioRole('editor', 'ad.updated', id)
  const db = load()
  const ad = db.ads.find((a) => a.id === id)
  if (!ad) throw new MockError(404, 'AD_NOT_FOUND', 'That ad was not found.')
  adFields(body, ad)
  checkAd(ad)
  if (body.status === 'active' && ad.image_status !== 'ready') {
    throw new MockError(409, 'AD_IMAGE_REQUIRED', 'Add the ad’s picture before switching it on.')
  }
  if (body.status === 'active' || body.status === 'paused' || body.status === 'draft') {
    ad.status = body.status
  }
  save(db)
  return studioAd(ad, clock())
}

export function deleteAd(id: string): void {
  requireStudioRole('editor', 'ad.deleted', id)
  const db = load()
  db.ads = db.ads.filter((a) => a.id !== id)
  save(db)
}

export function adStats(id: string, days: number): AdDay[] {
  requireStudioRole('editor')
  const ad = load().ads.find((a) => a.id === id)
  if (!ad) throw new MockError(404, 'AD_NOT_FOUND', 'That ad was not found.')
  const since = new Date(clock() - days * DAY).toISOString().slice(0, 10)
  return Object.entries(ad.stats)
    .filter(([day]) => day >= since)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, s]) => ({ day, ...s }))
}

export function startAdUpload(id: string, body: Record<string, unknown>) {
  requireStudioRole('editor')
  if (!load().ads.some((a) => a.id === id)) {
    throw new MockError(404, 'AD_NOT_FOUND', 'That ad was not found.')
  }
  const size = Number(body.size)
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(body.content_type))) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Use a JPEG, PNG or WebP picture.')
  }
  if (!(size > 0) || size > 2 * 1024 * 1024) {
    throw new MockError(422, 'AD_IMAGE_TOO_LARGE', 'Use a picture of 2 MB or less.')
  }
  const key = `ads/${id}/${hex(12)}`
  return {
    key,
    url: `/mock-storage/${key}`,
    headers: {
      'Content-Type': String(body.content_type),
      'x-amz-checksum-sha256': String(body.sha256),
    },
  }
}

/** The preview has no sandbox: the picture is "converted" to the title art stand-in. */
export function setAdImage(id: string, body: Record<string, unknown>): StudioAd {
  requireStudioRole('editor', 'ad.image_requested', id)
  const db = load()
  const ad = db.ads.find((a) => a.id === id)
  if (!ad) throw new MockError(404, 'AD_NOT_FOUND', 'That ad was not found.')
  if (!String(body.key ?? '').startsWith(`ads/${id}/`)) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Upload the picture first.')
  }
  ad.images = artImages(ad.placement)
  ad.image_status = 'ready'
  ad.image_error = ''
  save(db)
  return studioAd(ad, clock())
}

// "Export my data" (D-134): payments, memberships and tickets.
registerAccountData({
  exportFor: (userId) => {
    const db = load()
    const payments = db.payments.filter((p) => p.user_id === userId)
    const ids = new Set(payments.map((p) => p.id))
    return {
      records: {
        payments,
        subscriptions: db.subscriptions.filter((s) => s.user_id === userId),
        premiere_tickets: db.tickets.filter((t) => t.user_id === userId),
        party_ticket_packs: db.packs.filter((p) => ids.has(p.payment_id)),
      },
    }
  },
  remove: (userId) => {
    const db = load()
    db.payments = db.payments.filter((p) => p.user_id !== userId)
    db.subscriptions = db.subscriptions.filter((s) => s.user_id !== userId)
    db.tickets = db.tickets.filter((t) => t.user_id !== userId)
    save(db)
  },
})
