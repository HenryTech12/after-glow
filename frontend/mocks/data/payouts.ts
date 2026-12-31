// Producer payouts for the preview (P3, D-114 to D-121), with the API's rules: the month's pool
// split by qualified watch time at each producer's share, premiere tickets straight to the
// title's producer, a reserve held back, withholding, a minimum payout with balances carried
// over, a 48-hour hold on a changed bank account, and runs that are prepared, reviewed and
// approved by their digest. No money moves here: approved transfers settle at once, as the
// preview has no bank. The figures are sample figures, not anyone's earnings.
import type {
  AccountResolved,
  AdRevenue,
  PayoutAccount,
  PayoutBank,
  PayoutBlock,
  PayoutEarning,
  PayoutFigures,
  PayoutLine,
  PayoutLineStatus,
  PayoutRun,
  PayoutRunDetail,
  PayoutsMe,
  PayoutStatementRow,
  WatchFlag,
  WatchFlagReason,
} from '@/lib/api/types'

import { passwordMatches, registerAccountData, viewer } from './accounts'
import { allTitles } from './catalogue'
import { MockError } from './errors'
import { requireStudioRole } from './studio'

const STORAGE_KEY = 'afterglow-mock-payouts'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// The preview's settings. On the API each comes from the environment (PAYOUT_*).
export const SETTINGS = {
  withholding_pct: 5,
  reserve_pct: 10,
  reserve_days: 60,
  minimum_kobo: 500_000,
  hold_hours: 48,
}
const VAT_BP = 750

export const BANKS: PayoutBank[] = [
  { name: 'Access Bank', code: '044' },
  { name: 'First Bank of Nigeria', code: '011' },
  { name: 'Guaranty Trust Bank', code: '058' },
  { name: 'Zenith Bank', code: '057' },
]

interface Producer {
  user_id: string
  name: string
  email: string
  licensor: string
  titles: { id: string; name: string; share_bp: number; weight: number }[]
}
interface StoredAccount extends PayoutAccount {
  user_id: string
}
interface StoredLine extends PayoutLine {
  user_id: string
}
interface StoredRun extends PayoutRun {
  lines: StoredLine[]
}
interface LedgerEntry {
  user_id: string
  kind:
    'earning' | 'withholding' | 'reserve_held' | 'reserve_released' | 'payout' | 'payout_returned'
  amount: number
  at: number
  release_at: number | null
  released_at: number | null
}
interface Stored {
  producers: Producer[]
  accounts: StoredAccount[]
  tokens: Record<
    string,
    { user_id: string; bank: string; last4: string; name: string; exp: number }
  >
  runs: StoredRun[]
  ledger: LedgerEntry[]
  ads: AdRevenue[]
  flags: (WatchFlag & { month: string })[]
  blocks: PayoutBlock[]
  seeded: boolean
}

const empty = (): Stored => ({
  producers: [],
  accounts: [],
  tokens: {},
  runs: [],
  ledger: [],
  ads: [],
  flags: [],
  blocks: [],
  seeded: false,
})
let memory: Stored | null = null
let clock: () => number = () => Date.now()

/** Test helper: run the preview on another clock. */
export function setPayoutsClock(fn?: () => number) {
  clock = fn ?? (() => Date.now())
}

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
  if (!db.seeded) {
    seed(db)
    save(db)
  }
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

/** Test helper: forget every account, run and entry. */
export function resetPayouts() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

const hex = (n: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const uuid = () => crypto.randomUUID()
const iso = (ms: number) => new Date(ms).toISOString()

/** YYYY-MM of a time, in Lagos (UTC+1 all year). */
function monthOf(ms: number): string {
  const d = new Date(ms + HOUR)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + by, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
const firstDay = (month: string) => `${month}-01`

/** Deterministic, so a month prepared twice gives the same figures. */
function noise(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

function digestOf(value: unknown): string {
  const text = JSON.stringify(value)
  let out = ''
  for (let i = 0; i < 8; i++) {
    out += Math.floor(noise(`${i}:${text}`) * 0xffffffff)
      .toString(16)
      .padStart(8, '0')
  }
  return out
}

const shareOf = (kobo: number, bp: number) => Math.trunc((kobo * bp) / 10_000)

function seedProducers(): Producer[] {
  const titles = allTitles().filter((t) => ['NG', 'GH'].includes(t.country))
  const pick = (i: number) => titles[i % Math.max(1, titles.length)]
  const mk = (i: number, share: number, weight: number) => {
    const t = pick(i)
    return { id: t?.id ?? `t${i}`, name: t?.title ?? `Title ${i}`, share_bp: share, weight }
  }
  return [
    {
      user_id: 'mock-producer-ada',
      name: 'Ada Okafor',
      email: 'ada.producer@example.com',
      licensor: 'Ada Okafor Films Ltd',
      titles: [mk(0, 6000, 9), mk(1, 6000, 4)],
    },
    {
      user_id: 'mock-producer-kola',
      name: 'Kola Adeyemi',
      email: 'kola.producer@example.com',
      licensor: 'Kola Pictures',
      titles: [mk(2, 5000, 5)],
    },
    {
      user_id: 'mock-producer-efe',
      name: 'Efe Ighodaro',
      email: 'efe.producer@example.com',
      licensor: 'Efe Ighodaro',
      titles: [mk(3, 5500, 0.4)],
    },
  ]
}

function seed(db: Stored) {
  db.seeded = true
  db.producers = seedProducers()
  const now = clock()
  const account = (user_id: string, bank: string, last4: string, name: string) =>
    db.accounts.push({
      id: uuid(),
      user_id,
      bank_name: bank,
      last4,
      account_name: name,
      status: 'active',
      hold_until: null,
      created_at: iso(now - 120 * DAY),
    })
  account('mock-producer-ada', 'Guaranty Trust Bank', '4821', 'ADA OKAFOR FILMS LTD')
  account('mock-producer-kola', 'Zenith Bank', '1190', 'ADEYEMI KOLAWOLE')
  // Two months ago, paid; last month is left for the admin to prepare.
  const paid = shiftMonth(monthOf(now), -2)
  db.ads.push(adEntry(paid, 'Kola Drinks', 215_000_00 / 100, null, 'Sponsor slot on Home'))
  for (const p of db.producers.slice(0, 2)) {
    const t = p.titles[0]
    if (t) db.flags.push(sampleFlag(paid, t.id, 'repeat_views', 38))
  }
  const run = buildRun(db, paid, 'Preview admin', now - 25 * DAY)
  approveRun(db, run, 'Preview admin', now - 24 * DAY)
  db.runs.push(run)
  db.ads.push(adEntry(shiftMonth(paid, 1), 'Kola Drinks', 180_000, null, 'Sponsor slot on Home'))
  const last = shiftMonth(paid, 1)
  const t0 = db.producers[0]?.titles[0]
  const t1 = db.producers[1]?.titles[0]
  if (t0) db.flags.push(sampleFlag(last, t0.id, 'automation', 112))
  if (t1) db.flags.push(sampleFlag(last, t1.id, 'shared_network', 47))
  if (t0) db.flags.push(sampleFlag(last, t0.id, 'account_hours', 960))
}

function adEntry(
  month: string,
  sponsor: string,
  amountNgn: number,
  adId: string | null,
  note: string,
): AdRevenue {
  const amount = Math.round(amountNgn * 100)
  const vat = Math.round((amount * VAT_BP) / (10_000 + VAT_BP))
  return {
    id: uuid(),
    month: firstDay(month),
    sponsor,
    ad_id: adId,
    amount_kobo: amount,
    vat_kobo: vat,
    net_kobo: amount - vat,
    note,
    created_at: iso(clock()),
  }
}

function sampleFlag(
  month: string,
  titleId: string,
  reason: WatchFlagReason,
  minutes: number,
): WatchFlag & { month: string } {
  const [y, m] = month.split('-').map(Number)
  return {
    month,
    session_id: hex(16),
    reason,
    note: '',
    title_id: titleId,
    user_id: null,
    qualified_at: iso(Date.UTC(y ?? 1970, (m ?? 1) - 1, 12, 20)),
    credited_minutes: minutes,
    device: reason === 'automation' ? 'HeadlessChrome on Linux' : 'Chrome on Android',
    cleared_at: null,
    clear_note: null,
  }
}

function balance(db: Stored, userId: string): number {
  return db.ledger.filter((e) => e.user_id === userId).reduce((n, e) => n + e.amount, 0)
}

function accountsOf(db: Stored, userId: string, at: number) {
  for (const a of db.accounts) {
    // A change whose hold has passed replaces the old account.
    if (
      a.user_id === userId &&
      a.status === 'pending' &&
      a.hold_until &&
      Date.parse(a.hold_until) <= at
    ) {
      for (const old of db.accounts) {
        if (old.user_id === userId && old.status === 'active') old.status = 'replaced'
      }
      a.status = 'active'
      a.hold_until = null
    }
  }
  const mine = db.accounts.filter((a) => a.user_id === userId)
  return {
    active: mine.find((a) => a.status === 'active') ?? null,
    pending: mine.find((a) => a.status === 'pending') ?? null,
  }
}

/** A copy without the fields only the preview keeps. */
function without<T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...o }
  for (const k of keys) delete copy[k]
  return copy
}

const strip = (a: StoredAccount): PayoutAccount => without(a, 'user_id')

function buildRun(db: Stored, month: string, actor: string, at: number): StoredRun {
  const prev = db.runs.find(
    (r) => r.status === 'approved' && r.month === firstDay(shiftMonth(month, -1)),
  )
  const ads = db.ads.filter((a) => a.month === firstDay(month)).reduce((n, a) => n + a.net_kobo, 0)
  const scale = 0.85 + noise(month) * 0.3
  const subscriptions = Math.round(62_400_000 * scale)
  const fees = Math.round(subscriptions * 0.0152)
  const refunds = Math.round(420_000 * scale)
  const carriedIn = Number(prev?.figures.carried_out_kobo ?? 0)
  const gross = subscriptions + ads - refunds + carriedIn
  const flags = db.flags.filter((f) => f.month === month && !f.cleared_at)
  const rows = db.producers.flatMap((p) =>
    p.titles.map((t) => {
      const seconds = Math.round(t.weight * 3600 * (40 + noise(`${month}:${t.id}`) * 30))
      const excluded = flags
        .filter((f) => f.title_id === t.id)
        .reduce((n, f) => n + f.credited_minutes * 60, 0)
      return { p, t, seconds, excluded }
    }),
  )
  const platform = 900_000
  const total = rows.reduce((n, r) => n + r.seconds, 0) + platform
  const lines: StoredLine[] = []
  for (const p of db.producers) {
    const earnings: PayoutEarning[] = rows
      .filter((r) => r.p === p)
      .map(({ t, seconds, excluded }) => {
        const g = gross > 0 ? Math.floor((gross * seconds) / total) : 0
        const f = gross > 0 ? Math.floor((fees * seconds) / total) : 0
        return {
          title_id: t.id,
          title_name: t.name,
          kind: 'pool' as const,
          views: Math.floor(seconds / 2400),
          qualified_minutes: Math.round(seconds / 6) / 10,
          excluded_minutes: Math.round(excluded / 6) / 10,
          gross_kobo: g,
          fees_kobo: f,
          share_bp: t.share_bp,
          share_kobo: shareOf(g - f, t.share_bp),
        }
      })
    const premiere = p.user_id === 'mock-producer-ada' && p.titles[0]
    if (premiere) {
      const g = Math.round(2_790_000 * scale)
      const f = Math.round(g * 0.015)
      earnings.push({
        title_id: premiere.id,
        title_name: premiere.name,
        kind: 'premiere',
        views: Math.round(31 * scale),
        qualified_minutes: Math.round(3_600 * scale) / 1,
        excluded_minutes: 0,
        gross_kobo: g,
        fees_kobo: f,
        share_bp: premiere.share_bp,
        share_kobo: shareOf(g - f, premiere.share_bp),
      })
    }
    const earned = earnings.reduce((n, e) => n + e.share_kobo, 0)
    const carried = balance(db, p.user_id)
    if (earned === 0 && carried === 0) continue
    const withheld = earned > 0 ? shareOf(earned, SETTINGS.withholding_pct * 100) : 0
    const reserve = earned > 0 ? shareOf(earned - withheld, SETTINGS.reserve_pct * 100) : 0
    const payable = carried + earned - withheld - reserve
    const { active, pending } = accountsOf(db, p.user_id, at)
    const status: PayoutLineStatus =
      payable <= 0
        ? 'nothing_due'
        : pending
          ? 'account_on_hold'
          : !active
            ? 'no_account'
            : payable < SETTINGS.minimum_kobo
              ? 'below_minimum'
              : 'pay'
    lines.push({
      id: uuid(),
      user_id: p.user_id,
      producer_id: p.user_id,
      producer_name: p.name,
      producer_email: p.email,
      licensor: p.licensor,
      earnings_kobo: earned,
      withholding_kobo: withheld,
      reserve_kobo: reserve,
      released_kobo: 0,
      carried_kobo: carried,
      payable_kobo: payable,
      status,
      bank_name: active?.bank_name ?? null,
      account_last4: active?.last4 ?? null,
      account_name: active?.account_name ?? null,
      name_differs:
        !!active &&
        !active.account_name.toLowerCase().includes(p.licensor.split(' ')[0]?.toLowerCase() ?? ''),
      earnings,
      transfers: [],
    })
  }
  const figures: PayoutFigures = {
    month: firstDay(month),
    timezone: 'Africa/Lagos',
    subscriptions_kobo: subscriptions,
    subscription_fees_kobo: fees,
    ads_kobo: ads,
    refunds_kobo: refunds,
    carried_in_kobo: carriedIn,
    pool_kobo: Math.max(0, gross - fees),
    carried_out_kobo: Math.min(0, gross - fees),
    qualified_seconds: total,
    excluded_seconds: flags.reduce((n, f) => n + f.credited_minutes * 60, 0),
    platform_seconds: platform,
    flags_added: {},
    withholding_pct: SETTINGS.withholding_pct,
    reserve_pct: SETTINGS.reserve_pct,
    reserve_days: SETTINGS.reserve_days,
    minimum_kobo: SETTINGS.minimum_kobo,
  }
  const pay = lines.filter((l) => l.status === 'pay')
  return {
    id: uuid(),
    month: firstDay(month),
    status: 'draft',
    digest: digestOf({ figures, lines: lines.map((l) => without(l, 'id')) }),
    figures,
    prepared_by: actor,
    prepared_at: iso(at),
    approved_by: null,
    approved_at: null,
    total_payable_kobo: pay.reduce((n, l) => n + l.payable_kobo, 0),
    paying: pay.length,
    lines,
  }
}

function approveRun(db: Stored, run: StoredRun, actor: string, at: number) {
  for (const l of run.lines) {
    const add = (kind: LedgerEntry['kind'], amount: number, release_at: number | null = null) =>
      amount !== 0 &&
      db.ledger.push({ user_id: l.user_id, kind, amount, at, release_at, released_at: null })
    add('earning', l.earnings_kobo)
    add('withholding', -l.withholding_kobo)
    add('reserve_held', -l.reserve_kobo, at + SETTINGS.reserve_days * DAY)
    if (l.status === 'pay') {
      const reference = `agpay-${run.month.slice(0, 7).replace('-', '')}-${l.id.replaceAll('-', '').slice(0, 16)}-1`
      // The preview has no bank: the transfer settles at once.
      l.transfers.push({
        id: uuid(),
        attempt: 1,
        reference,
        amount_kobo: l.payable_kobo,
        status: 'success',
        failure: null,
        completed_at: iso(at),
      })
      add('payout', -l.payable_kobo)
    }
  }
  run.status = 'approved'
  run.approved_by = actor
  run.approved_at = iso(at)
}

/** Reserves past their date go back to the producer's balance (the API's beat does this). */
function releaseDue(db: Stored, at: number) {
  for (const e of db.ledger) {
    if (e.kind === 'reserve_held' && !e.released_at && e.release_at && e.release_at <= at) {
      e.released_at = at
      db.ledger.push({
        user_id: e.user_id,
        kind: 'reserve_released',
        amount: -e.amount,
        at,
        release_at: null,
        released_at: null,
      })
    }
  }
}

function me_(): { id: string; name: string; email: string } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to use Studio.')
  return { id: v.user.id, name: v.user.display_name, email: v.user.email }
}

/** A producer seen for the first time gets two sample titles, so the preview has figures. */
function ensureProducer(db: Stored, u: { id: string; name: string; email: string }) {
  if (db.producers.some((p) => p.user_id === u.id)) return
  const titles = allTitles()
    .filter((t) => t.country === 'NG')
    .slice(4, 6)
  db.producers.push({
    user_id: u.id,
    name: u.name,
    email: u.email,
    licensor: u.name,
    titles: titles.map((t, i) => ({ id: t.id, name: t.title, share_bp: 6000, weight: 3 - i })),
  })
}

// ---- Producers ---------------------------------------------------------------------------------

export function payoutsMe(): PayoutsMe {
  requireStudioRole('creator')
  const u = me_()
  const db = load()
  const at = clock()
  ensureProducer(db, u)
  releaseDue(db, at)
  const { active, pending } = accountsOf(db, u.id, at)
  const held = db.ledger.filter(
    (e) => e.user_id === u.id && e.kind === 'reserve_held' && !e.released_at,
  )
  const statements: PayoutStatementRow[] = db.runs
    .filter((r) => r.status === 'approved')
    .flatMap((r) =>
      r.lines
        .filter((l) => l.user_id === u.id)
        .map((l) => {
          const t = l.transfers.at(-1)
          return {
            line_id: l.id,
            month: r.month,
            run_status: r.status,
            earnings_kobo: l.earnings_kobo,
            payable_kobo: l.payable_kobo,
            status: l.status,
            transfer_reference: t?.reference ?? null,
            transfer_status: t?.status ?? null,
          }
        }),
    )
    .sort((a, b) => b.month.localeCompare(a.month))
  save(db)
  const next = held.map((e) => e.release_at ?? 0).filter(Boolean)
  return {
    account: active ? strip(active) : null,
    pending: pending ? strip(pending) : null,
    balance_kobo: balance(db, u.id),
    reserve_held_kobo: held.reduce((n, e) => n - e.amount, 0),
    next_reserve_release: next.length ? iso(Math.min(...next)) : null,
    minimum_kobo: SETTINGS.minimum_kobo,
    withholding_pct: SETTINGS.withholding_pct,
    reserve_pct: SETTINGS.reserve_pct,
    reserve_days: SETTINGS.reserve_days,
    hold_hours: SETTINGS.hold_hours,
    statements,
  }
}

export function banks(): PayoutBank[] {
  requireStudioRole('creator')
  return BANKS
}

export function resolveAccount(body: Record<string, unknown>): AccountResolved {
  requireStudioRole('creator')
  const u = me_()
  const number = String(body.account_number ?? '')
  const bank = BANKS.find((b) => b.code === body.bank_code)
  const problems: Record<string, string> = {}
  if (!/^\d{10}$/.test(number)) problems.account_number = 'Account numbers have 10 digits.'
  if (!bank) problems.bank_code = 'Choose your bank.'
  if (Object.keys(problems).length) {
    throw new MockError(
      422,
      'VALIDATION_ERROR',
      Object.values(problems)[0] ?? 'Check the account.',
      Object.entries(problems).map(([f, msg]) => ({ loc: ['body', f], msg, type: 'value_error' })),
    )
  }
  // As in the API's stand-in: numbers ending 0000 are refused by the bank.
  if (number.endsWith('0000') || !bank) {
    throw new MockError(
      422,
      'PAYOUT_ACCOUNT_UNRESOLVED',
      'Paystack couldn’t find that account. Check the number and the bank.',
    )
  }
  const db = load()
  const token = hex(16)
  const name = `${u.name.toUpperCase()} (PREVIEW)`
  db.tokens[token] = {
    user_id: u.id,
    bank: bank.name,
    last4: number.slice(-4),
    name,
    exp: clock() + 15 * 60_000,
  }
  save(db)
  return { token, bank_name: bank.name, last4: number.slice(-4), account_name: name }
}

export async function confirmAccount(body: Record<string, unknown>): Promise<PayoutAccount> {
  requireStudioRole('creator')
  const u = me_()
  const db = load()
  const token = String(body.token ?? '')
  const found = db.tokens[token]
  delete db.tokens[token]
  if (!found || found.user_id !== u.id || found.exp < clock()) {
    save(db)
    throw new MockError(
      409,
      'PAYOUT_RESOLVE_EXPIRED',
      'Look the account up again: that check has expired.',
    )
  }
  if (!(await passwordMatches(body.password))) {
    save(db)
    throw new MockError(422, 'VALIDATION_ERROR', 'Your password is not right.', [
      { loc: ['body', 'password'], msg: 'Your password is not right.', type: 'value_error' },
    ])
  }
  const at = clock()
  const { active } = accountsOf(db, u.id, at)
  for (const a of db.accounts) {
    if (a.user_id === u.id && a.status === 'pending') a.status = 'cancelled'
  }
  const row: StoredAccount = {
    id: uuid(),
    user_id: u.id,
    bank_name: found.bank,
    last4: found.last4,
    account_name: found.name,
    status: active ? 'pending' : 'active',
    hold_until: active ? iso(at + SETTINGS.hold_hours * HOUR) : null,
    created_at: iso(at),
  }
  db.accounts.push(row)
  save(db)
  requireStudioRole(
    'creator',
    active ? 'payouts.account_change_requested' : 'payouts.account_added',
    row.id,
  )
  return strip(row)
}

export function cancelChange(): void {
  requireStudioRole('creator')
  const u = me_()
  const db = load()
  const pending = db.accounts.find((a) => a.user_id === u.id && a.status === 'pending')
  if (!pending) throw new MockError(404, 'PAYOUT_NO_PENDING_CHANGE', 'There’s no change waiting.')
  pending.status = 'cancelled'
  save(db)
  requireStudioRole('creator', 'payouts.account_change_cancelled', pending.id)
}

// ---- Statements --------------------------------------------------------------------------------

const naira = (kobo: number) => (kobo / 100).toFixed(2)

function statementLine(lineId: string): { run: StoredRun; line: StoredLine } {
  const db = load()
  const v = me_()
  let admin = true
  try {
    requireStudioRole('admin')
  } catch {
    admin = false
  }
  for (const run of db.runs) {
    const line = run.lines.find((l) => l.id === lineId)
    if (line && (admin || (line.user_id === v.id && run.status === 'approved')))
      return { run, line }
  }
  throw new MockError(404, 'PAYOUT_STATEMENT_NOT_FOUND', 'No such statement.')
}

const csvCell = (v: string | number) => {
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}
const csv = (rows: (string | number)[][]) =>
  rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'

function statementName(run: StoredRun, line: StoredLine, ext: string) {
  const who = line.licensor
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `afterglow-statement-${run.month.slice(0, 7)}-${who}.${ext}`
}

const file = (body: BlobPart, type: string, filename: string) =>
  new Response(body, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  })

export function statementCsv(lineId: string): Response {
  requireStudioRole('creator')
  const { run, line } = statementLine(lineId)
  const t = line.transfers.at(-1)
  const rows: (string | number)[][] = [
    ['statement', `Afterglow earnings statement (preview)`],
    ['month', run.month.slice(0, 7)],
    ['producer', line.licensor],
    ['run_status', run.status],
    [],
    [
      'title',
      'source',
      'views',
      'qualified_minutes',
      'excluded_minutes',
      'gross_ngn',
      'paystack_fees_ngn',
      'share_pct',
      'share_ngn',
    ],
    ...line.earnings.map((e) => [
      e.title_id ?? '',
      e.kind === 'pool' ? 'Revenue pool' : 'Premiere tickets',
      e.views,
      e.qualified_minutes.toFixed(1),
      e.excluded_minutes.toFixed(1),
      naira(e.gross_kobo),
      naira(e.fees_kobo),
      e.share_bp / 100,
      naira(e.share_kobo),
    ]),
    [],
    ['share_ngn', naira(line.earnings_kobo)],
    ['withholding_ngn', naira(line.withholding_kobo)],
    ['withholding_pct', run.figures.withholding_pct],
    ['reserve_held_ngn', naira(line.reserve_kobo)],
    ['balance_brought_forward_ngn', naira(line.carried_kobo)],
    ['reserve_released_ngn', naira(line.released_kobo)],
    ['payable_ngn', naira(line.payable_kobo)],
    ['net_paid_ngn', naira(t?.status === 'success' ? t.amount_kobo : 0)],
    ['status', line.status],
    ['transfer_reference', t?.reference ?? ''],
    ['transfer_status', t?.status ?? ''],
  ]
  return file(csv(rows), 'text/csv; charset=utf-8', statementName(run, line, 'csv'))
}

/** A one-page PDF in Helvetica, as the API's writer makes (fewer details: it's the preview). */
function pdfOf(lines: string[]): Uint8Array<ArrayBuffer> {
  const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (c) => `\\${c}`)
  const text = lines
    .map(
      (l, i) =>
        `BT /F${i === 0 ? 2 : 1} ${i === 0 ? 16 : 10} Tf 48 ${790 - i * (i === 0 ? 30 : 16)} Td (${esc(l)}) Tj ET`,
    )
    .join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(new TextEncoder().encode(out))
}

export function statementPdf(lineId: string): Response {
  requireStudioRole('creator')
  const { run, line } = statementLine(lineId)
  const t = line.transfers.at(-1)
  const ngn = (k: number) =>
    `NGN ${(k / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`
  const body = pdfOf([
    `Earnings statement ${run.month.slice(0, 7)}${run.status === 'draft' ? ' (DRAFT)' : ''}`,
    `Producer: ${line.licensor}`,
    'Preview statement: sample figures, no money has moved.',
    '',
    ...line.earnings.map(
      (e) =>
        `${e.title_name} (${e.kind === 'pool' ? 'pool' : 'premiere'}): ${e.views} views, ${e.qualified_minutes.toFixed(1)} min, ${e.excluded_minutes.toFixed(1)} min excluded, share ${ngn(e.share_kobo)}`,
    ),
    '',
    `Your share: ${ngn(line.earnings_kobo)}`,
    `Withholding (${run.figures.withholding_pct}%): ${ngn(line.withholding_kobo)}`,
    `Reserve held (${run.figures.reserve_pct}%, ${run.figures.reserve_days} days): ${ngn(line.reserve_kobo)}`,
    `Balance brought forward: ${ngn(line.carried_kobo)}`,
    `Payable: ${ngn(line.payable_kobo)}`,
    `Transfer: ${t ? `${t.reference} (${t.status})` : 'none'}`,
  ])
  return file(body, 'application/pdf', statementName(run, line, 'pdf'))
}

// ---- Admins ------------------------------------------------------------------------------------

const summary = (r: StoredRun): PayoutRun => without(r, 'lines')
const detail = (r: StoredRun): PayoutRunDetail => ({
  ...r,
  lines: r.lines.map((l) => without(l, 'user_id')),
})

export function listRuns(): PayoutRun[] {
  requireStudioRole('admin')
  return load()
    .runs.filter((r) => r.status !== 'discarded')
    .sort((a, b) => b.month.localeCompare(a.month))
    .map(summary)
}

export function getRun(id: string): PayoutRunDetail {
  requireStudioRole('admin')
  const r = load().runs.find((x) => x.id === id && x.status !== 'discarded')
  if (!r) throw new MockError(404, 'PAYOUT_RUN_NOT_FOUND', 'No such payout run.')
  return detail(r)
}

function parseMonth(v: unknown): string {
  const s = String(v ?? '')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) {
    throw new MockError(422, 'PAYOUT_MONTH_INVALID', 'Give the month as YYYY-MM.')
  }
  return s
}

export function prepareRun(body: Record<string, unknown>): PayoutRunDetail {
  requireStudioRole('admin')
  const month = parseMonth(body.month)
  const db = load()
  const at = clock()
  if (month >= monthOf(at)) {
    throw new MockError(409, 'PAYOUT_MONTH_OPEN', 'A month can be paid out once it has ended.')
  }
  const live = db.runs.filter((r) => r.status !== 'discarded')
  if (live.some((r) => r.status === 'approved' && r.month === firstDay(month))) {
    throw new MockError(409, 'PAYOUT_RUN_APPROVED', 'That month has already been paid out.')
  }
  if (live.some((r) => r.status === 'approved' && r.month > firstDay(month))) {
    throw new MockError(409, 'PAYOUT_MONTH_OUT_OF_ORDER', 'A later month has already been paid.')
  }
  const other = live.find((r) => r.status === 'draft' && r.month !== firstDay(month))
  if (other) {
    throw new MockError(
      409,
      'PAYOUT_DRAFT_OPEN',
      `Approve or discard the ${other.month.slice(0, 7)} draft first.`,
    )
  }
  for (const r of live) if (r.status === 'draft') r.status = 'discarded'
  releaseDue(db, at)
  const v = viewer()
  const run = buildRun(db, month, v?.user.display_name ?? 'Admin', at)
  db.runs.push(run)
  save(db)
  requireStudioRole('admin', 'payouts.run_prepared', run.id)
  return detail(run)
}

export function approve(id: string, body: Record<string, unknown>): PayoutRunDetail {
  requireStudioRole('admin')
  const db = load()
  const run = db.runs.find((r) => r.id === id && r.status !== 'discarded')
  if (!run) throw new MockError(404, 'PAYOUT_RUN_NOT_FOUND', 'No such payout run.')
  if (run.status !== 'draft') {
    throw new MockError(409, 'PAYOUT_RUN_NOT_DRAFT', 'Only a draft can be approved.')
  }
  const changed = run.lines.some((l) => balance(db, l.user_id) !== l.carried_kobo)
  if (body.digest !== run.digest || changed) {
    throw new MockError(
      409,
      'PAYOUT_RUN_CHANGED',
      'This draft changed since you reviewed it. Review it again.',
    )
  }
  const at = clock()
  // An account changed since the draft: that line waits, as on the API.
  for (const l of run.lines) {
    if (l.status === 'pay' && accountsOf(db, l.user_id, at).pending) l.status = 'account_on_hold'
  }
  approveRun(db, run, viewer()?.user.display_name ?? 'Admin', at)
  const pay = run.lines.filter((l) => l.status === 'pay')
  run.paying = pay.length
  run.total_payable_kobo = pay.reduce((n, l) => n + l.payable_kobo, 0)
  save(db)
  requireStudioRole('admin', 'payouts.run_approved', run.id)
  return detail(run)
}

export function discard(id: string): void {
  requireStudioRole('admin')
  const db = load()
  const run = db.runs.find((r) => r.id === id && r.status !== 'discarded')
  if (!run) throw new MockError(404, 'PAYOUT_RUN_NOT_FOUND', 'No such payout run.')
  if (run.status !== 'draft') {
    throw new MockError(409, 'PAYOUT_RUN_NOT_DRAFT', 'Only a draft can be discarded.')
  }
  run.status = 'discarded'
  save(db)
  requireStudioRole('admin', 'payouts.run_discarded', run.id)
}

export function exportCsv(): Response {
  requireStudioRole('admin', 'payouts.exported', 'all')
  const db = load()
  const rows: (string | number)[][] = [
    [
      'month',
      'producer',
      'licensor',
      'share_ngn',
      'withholding_ngn',
      'reserve_ngn',
      'carried_ngn',
      'payable_ngn',
      'status',
      'transfer_reference',
      'transfer_status',
      'approved_at',
    ],
  ]
  for (const run of db.runs
    .filter((r) => r.status === 'approved')
    .sort((a, b) => a.month.localeCompare(b.month))) {
    for (const l of run.lines) {
      const t = l.transfers.at(-1)
      rows.push([
        run.month.slice(0, 7),
        l.producer_name,
        l.licensor,
        naira(l.earnings_kobo),
        naira(l.withholding_kobo),
        naira(l.reserve_kobo),
        naira(l.carried_kobo),
        naira(l.payable_kobo),
        l.status,
        t?.reference ?? '',
        t?.status ?? '',
        run.approved_at ?? '',
      ])
    }
  }
  return file(csv(rows), 'text/csv; charset=utf-8', 'afterglow-payouts.csv')
}

function monthClosed(db: Stored, month: string) {
  if (db.runs.some((r) => r.status === 'approved' && r.month === firstDay(month))) {
    throw new MockError(409, 'PAYOUT_RUN_APPROVED', 'That month has already been paid out.')
  }
}

export function listAdRevenue(): AdRevenue[] {
  requireStudioRole('admin')
  return [...load().ads].sort((a, b) => b.month.localeCompare(a.month))
}

export function addAdRevenue(body: Record<string, unknown>): AdRevenue {
  requireStudioRole('admin')
  const month = (() => {
    const m = parseMonth(body.month)
    if (m > monthOf(clock())) {
      throw new MockError(422, 'PAYOUT_MONTH_INVALID', 'That month hasn’t started yet.')
    }
    return m
  })()
  const sponsor = String(body.sponsor ?? '').trim()
  const amount = Number(body.amount_ngn)
  if (sponsor.length < 2) throw new MockError(422, 'VALIDATION_ERROR', 'Name the sponsor.')
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new MockError(422, 'VALIDATION_ERROR', 'Give the amount received, in naira.')
  }
  const db = load()
  monthClosed(db, month)
  const entry = adEntry(
    month,
    sponsor,
    amount,
    (body.ad_id as string) || null,
    String(body.note ?? ''),
  )
  db.ads.push(entry)
  save(db)
  requireStudioRole('admin', 'payouts.ad_revenue_added', entry.id)
  return entry
}

export function removeAdRevenue(id: string): void {
  requireStudioRole('admin')
  const db = load()
  const entry = db.ads.find((a) => a.id === id)
  if (!entry) throw new MockError(404, 'AD_REVENUE_NOT_FOUND', 'No such entry.')
  monthClosed(db, entry.month.slice(0, 7))
  db.ads = db.ads.filter((a) => a.id !== id)
  save(db)
  requireStudioRole('admin', 'payouts.ad_revenue_removed', id)
}

export function listFlags(monthRaw: unknown): WatchFlag[] {
  requireStudioRole('admin')
  const month = parseMonth(monthRaw)
  return load()
    .flags.filter((f) => f.month === month)
    .map((f) => without(f, 'month'))
}

export function addFlag(body: Record<string, unknown>): { status: string } {
  requireStudioRole('admin')
  const db = load()
  const note = String(body.note ?? '').trim()
  if (note.length < 3) throw new MockError(422, 'VALIDATION_ERROR', 'Say why.')
  const session = String(body.session_id ?? '')
  const known = db.flags.find((f) => f.session_id === session)
  if (!known) {
    throw new MockError(404, 'PLAYBACK_SESSION_NOT_FOUND', 'No qualified viewing with that id.')
  }
  if (!db.flags.some((f) => f.session_id === session && f.reason === 'manual')) {
    db.flags.push({ ...known, reason: 'manual', note, cleared_at: null, clear_note: null })
  }
  save(db)
  requireStudioRole('admin', 'payouts.watch_flagged', session)
  return { status: 'flagged' }
}

export function clearFlag(session: string, reason: string, body: Record<string, unknown>) {
  requireStudioRole('admin')
  const db = load()
  const note = String(body.note ?? '').trim()
  if (note.length < 3) throw new MockError(422, 'VALIDATION_ERROR', 'Say why it is genuine.')
  const f = db.flags.find((x) => x.session_id === session && x.reason === reason)
  if (!f) throw new MockError(404, 'WATCH_FLAG_NOT_FOUND', 'No such flag.')
  f.cleared_at = iso(clock())
  f.clear_note = note
  save(db)
  requireStudioRole('admin', 'payouts.watch_flag_cleared', session)
  return { status: 'cleared' }
}

export function listBlocks(): PayoutBlock[] {
  requireStudioRole('admin')
  return load().blocks
}

export function addBlock(body: Record<string, unknown>): { status: string } {
  requireStudioRole('admin')
  const id = String(body.user_id ?? '')
  const reason = String(body.reason ?? '').trim()
  if (!/^[0-9a-f-]{36}$/i.test(id))
    throw new MockError(422, 'VALIDATION_ERROR', 'Give the account id.')
  if (reason.length < 3) throw new MockError(422, 'VALIDATION_ERROR', 'Say why.')
  const db = load()
  if (!db.blocks.some((b) => b.user_id === id)) {
    db.blocks.unshift({
      user_id: id,
      display_name: `Account ${id.slice(0, 8)}`,
      reason,
      created_at: iso(clock()),
    })
  }
  save(db)
  requireStudioRole('admin', 'payouts.account_blocked', id)
  return { status: 'blocked' }
}

export function removeBlock(id: string): void {
  requireStudioRole('admin')
  const db = load()
  db.blocks = db.blocks.filter((b) => b.user_id !== id)
  save(db)
  requireStudioRole('admin', 'payouts.account_unblocked', id)
}

// "Export my data" (D-134): a producer's bank accounts (last 4 digits only), payout lines and
// ledger.
registerAccountData({
  exportFor: (userId) => {
    const db = load()
    return {
      records: {
        payout_accounts: db.accounts.filter((a) => a.user_id === userId),
        payout_lines: db.runs.flatMap((r) => r.lines.filter((l) => l.user_id === userId)),
        producer_ledger: db.ledger.filter((e) => e.user_id === userId),
      },
    }
  },
  remove: (userId) => {
    const db = load()
    db.accounts = db.accounts.filter((a) => a.user_id !== userId)
    db.ledger = db.ledger.filter((e) => e.user_id !== userId)
    save(db)
  },
})
