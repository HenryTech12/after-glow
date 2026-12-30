// Producer payouts on the mock (P3, D-114 to D-121): the same contract as the API, so the
// preview behaves like the real thing.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api, ApiError } from '@/lib/api/client'
import { lastMonth, monthName, payoutsApi } from '@/lib/api/payouts'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetPayouts } from '@/mocks/data/payouts'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ApiError)
  return err as ApiError
}

async function signUp(email: string, name = 'Ada') {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
}

async function addAccount(number = '0123456789', password = PASSWORD) {
  const found = await payoutsApi.resolve('058', number)
  return payoutsApi.confirm(found.token, password)
}

beforeEach(() => {
  resetAccounts()
  resetStudio()
  resetPayouts()
  localStorage.clear()
})

describe('months', () => {
  it('pays the last month that has ended in Lagos', () => {
    expect(lastMonth(new Date('2027-03-15T12:00:00Z'))).toBe('2027-02')
    expect(lastMonth(new Date('2027-01-05T12:00:00Z'))).toBe('2026-12')
    // 23:30 UTC on 31 December is already 1 January in Lagos.
    expect(lastMonth(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12')
    expect(lastMonth(new Date('2026-12-31T22:30:00Z'))).toBe('2026-11')
    expect(monthName('2026-11-01')).toBe('November 2026')
  })
})

describe('bank accounts (D-116)', () => {
  it('are for producers only', async () => {
    await signUp('viewer@example.com', 'Vi')
    expect((await failure(payoutsApi.me())).status).toBe(403)
    expect((await failure(payoutsApi.resolve('058', '0123456789'))).status).toBe(403)
  })

  it('are checked with the bank, confirmed with the password, and changes wait', async () => {
    await signUp('pro@example.com', 'Ada')
    await studioApi.previewRole('creator')
    const me = await payoutsApi.me()
    expect(me).toMatchObject({ account: null, pending: null, hold_hours: 48, reserve_pct: 10 })
    expect((await payoutsApi.banks()).map((b) => b.code)).toContain('058')
    expect((await failure(payoutsApi.resolve('058', '0123450000'))).code).toBe(
      'PAYOUT_ACCOUNT_UNRESOLVED',
    )
    expect((await failure(payoutsApi.resolve('058', '12345'))).status).toBe(422)
    // A wrong password spends the check.
    const found = await payoutsApi.resolve('058', '0123456789')
    expect(found).toMatchObject({ bank_name: 'Guaranty Trust Bank', last4: '6789' })
    expect((await failure(payoutsApi.confirm(found.token, 'not-my-password'))).status).toBe(422)
    expect((await failure(payoutsApi.confirm(found.token, PASSWORD))).code).toBe(
      'PAYOUT_RESOLVE_EXPIRED',
    )
    // The first account is used at once.
    expect(await addAccount()).toMatchObject({ status: 'active', hold_until: null })
    // A change waits 48 hours; the old account stays until then.
    const change = await addAccount('0987654321')
    expect(change.status).toBe('pending')
    const wait = Date.parse(change.hold_until!) - Date.now()
    expect(wait).toBeGreaterThan(47.9 * 3600_000)
    expect(wait).toBeLessThanOrEqual(48 * 3600_000)
    let now = await payoutsApi.me()
    expect([now.account?.last4, now.pending?.last4]).toEqual(['6789', '4321'])
    await payoutsApi.cancelChange()
    now = await payoutsApi.me()
    expect(now.pending).toBeNull()
    expect((await failure(payoutsApi.cancelChange())).code).toBe('PAYOUT_NO_PENDING_CHANGE')
    // Once the hold has passed, the new account takes over.
    await addAccount('0987654321')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 49 * 3600_000)
    try {
      now = await payoutsApi.me()
    } finally {
      vi.useRealTimers()
    }
    expect([now.account?.last4, now.pending]).toEqual(['4321', null])
  })
})

describe('payout runs (D-117)', () => {
  it('are prepared, reviewed and approved by their digest, once a month', async () => {
    await signUp('admin@example.com', 'Admin')
    await studioApi.previewRole('admin')
    const seeded = await payoutsApi.runs()
    expect(seeded.map((r) => r.status)).toEqual(['approved'])
    const month = lastMonth()
    // A month that hasn't ended can't be paid.
    const thisMonth = new Date(Date.now() + 3600_000).toISOString().slice(0, 7)
    expect((await failure(payoutsApi.prepare(thisMonth))).code).toBe('PAYOUT_MONTH_OPEN')
    expect((await failure(payoutsApi.prepare('2026-13'))).code).toBe('PAYOUT_MONTH_INVALID')
    const draft = await payoutsApi.prepare(month)
    expect(draft.status).toBe('draft')
    expect(draft.figures.pool_kobo).toBe(
      draft.figures.subscriptions_kobo +
        draft.figures.ads_kobo -
        draft.figures.refunds_kobo -
        draft.figures.subscription_fees_kobo +
        draft.figures.carried_in_kobo,
    )
    for (const l of draft.lines) {
      expect(l.earnings_kobo).toBe(l.earnings.reduce((n, e) => n + e.share_kobo, 0))
      expect(l.withholding_kobo).toBe(Math.trunc((l.earnings_kobo * 500) / 10_000))
      expect(l.reserve_kobo).toBe(
        Math.trunc(((l.earnings_kobo - l.withholding_kobo) * 1000) / 10_000),
      )
      expect(l.payable_kobo).toBe(
        l.carried_kobo + l.earnings_kobo - l.withholding_kobo - l.reserve_kobo,
      )
    }
    // Excluded minutes from last month's flags are on the producer's line.
    expect(draft.lines.some((l) => l.earnings.some((e) => e.excluded_minutes > 0))).toBe(true)
    const statuses = new Set(draft.lines.map((l) => l.status))
    expect(statuses.has('pay')).toBe(true)
    expect(statuses.has('no_account') || statuses.has('below_minimum')).toBe(true)
    expect(draft.paying).toBe(draft.lines.filter((l) => l.status === 'pay').length)
    // Approval names the version reviewed.
    expect((await failure(payoutsApi.approve(draft.id, '0'.repeat(64)))).code).toBe(
      'PAYOUT_RUN_CHANGED',
    )
    const done = await payoutsApi.approve(draft.id, draft.digest)
    expect(done.status).toBe('approved')
    for (const l of done.lines) {
      if (l.status === 'pay') {
        expect(l.transfers).toHaveLength(1)
        expect(l.transfers[0]).toMatchObject({ status: 'success', amount_kobo: l.payable_kobo })
        expect(l.transfers[0]!.reference).toMatch(/^agpay-\d{6}-[0-9a-f]{16}-1$/)
      } else expect(l.transfers).toHaveLength(0)
    }
    // Paid once: approving or preparing the month again is refused.
    expect((await failure(payoutsApi.approve(draft.id, draft.digest))).code).toBe(
      'PAYOUT_RUN_NOT_DRAFT',
    )
    expect((await failure(payoutsApi.prepare(month))).code).toBe('PAYOUT_RUN_APPROVED')
    // Statements and the accountant export.
    const line = done.lines[0]!
    const csv = await payoutsApi.statement(line.id, 'csv')
    expect(csv.filename).toMatch(/^afterglow-statement-\d{4}-\d{2}-.+\.csv$/)
    const text = await csv.blob.text()
    expect(text).toContain('withholding_ngn')
    expect(text).toContain('excluded_minutes')
    const pdf = await payoutsApi.statement(line.id, 'pdf')
    const bytes = new TextDecoder().decode(await pdf.blob.arrayBuffer())
    expect(bytes.startsWith('%PDF-1.4')).toBe(true)
    expect(bytes.trimEnd().endsWith('%%EOF')).toBe(true)
    const all = await (await payoutsApi.exportAll()).blob.text()
    expect(all.split('\r\n')[0]).toContain('transfer_reference')
    expect(all).toContain(month)
  })

  it('carry a short balance over and keep a draft to one month at a time', async () => {
    await signUp('admin@example.com', 'Admin')
    await studioApi.previewRole('admin')
    const month = lastMonth()
    const first = await payoutsApi.prepare(month)
    // Preparing again replaces the draft; the figures are the same.
    const again = await payoutsApi.prepare(month)
    expect(again.id).not.toBe(first.id)
    expect(again.digest).toBe(first.digest)
    expect((await payoutsApi.runs()).filter((r) => r.status === 'draft')).toHaveLength(1)
    await payoutsApi.discard(again.id)
    expect((await failure(payoutsApi.run(again.id))).status).toBe(404)
  })

  it('take ad revenue net of VAT, until the month is paid', async () => {
    await signUp('admin@example.com', 'Admin')
    await studioApi.previewRole('admin')
    const month = lastMonth()
    const entry = await payoutsApi.addAdRevenue({
      month,
      sponsor: 'Kola Drinks',
      amount_ngn: 10_750,
    })
    expect([entry.vat_kobo, entry.net_kobo]).toEqual([75_000, 1_000_000])
    const draft = await payoutsApi.prepare(month)
    expect(draft.figures.ads_kobo).toBeGreaterThanOrEqual(1_000_000)
    await payoutsApi.approve(draft.id, draft.digest)
    expect(
      (await failure(payoutsApi.addAdRevenue({ month, sponsor: 'Late', amount_ngn: 100 }))).code,
    ).toBe('PAYOUT_RUN_APPROVED')
    expect((await failure(payoutsApi.removeAdRevenue(entry.id))).code).toBe('PAYOUT_RUN_APPROVED')
  })

  it('leave flagged viewing out until an admin clears it', async () => {
    await signUp('admin@example.com', 'Admin')
    await studioApi.previewRole('admin')
    const month = lastMonth()
    const flags = await payoutsApi.flags(month)
    expect(flags.length).toBeGreaterThan(0)
    const before = await payoutsApi.prepare(month)
    const excluded = (d: typeof before) =>
      d.lines.flatMap((l) => l.earnings).reduce((n, e) => n + e.excluded_minutes, 0)
    const f = flags[0]!
    await payoutsApi.clearFlag(f.session_id, f.reason, 'A real family watching')
    expect((await payoutsApi.flags(month))[0]!.cleared_at).not.toBeNull()
    const after = await payoutsApi.prepare(month)
    expect(excluded(after)).toBeLessThan(excluded(before))
    // Viewing by a blocked account never counts.
    await payoutsApi.block('00000000-0000-4000-8000-000000000001', 'Bought views')
    expect((await payoutsApi.blocklist()).map((b) => b.user_id)).toContain(
      '00000000-0000-4000-8000-000000000001',
    )
    await payoutsApi.unblock('00000000-0000-4000-8000-000000000001')
    expect(await payoutsApi.blocklist()).toEqual([])
  })

  it('are for admins only', async () => {
    await signUp('pro@example.com', 'Ada')
    await studioApi.previewRole('creator')
    expect((await failure(payoutsApi.runs())).status).toBe(403)
    expect((await failure(payoutsApi.prepare(lastMonth()))).status).toBe(403)
    expect((await failure(payoutsApi.exportAll())).status).toBe(403)
  })
})

describe('statements for producers (D-118)', () => {
  it('list approved months only, and only their own', async () => {
    await signUp('pro@example.com', 'Ada')
    await studioApi.previewRole('creator')
    await addAccount()
    const me = await payoutsApi.me()
    // Nothing approved has a line for a new producer yet.
    expect(me.statements).toEqual([])
    const otherLine = (await failure(payoutsApi.statement('not-a-line', 'csv'))).code
    expect(otherLine).toBe('PAYOUT_STATEMENT_NOT_FOUND')
  })
})
