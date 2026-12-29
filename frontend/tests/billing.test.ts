// Monetisation on the mock (P2, D-107 to D-113): the same contract as the API, so the preview
// behaves like the real thing. The browser never settles a payment; verify does.
import { beforeEach, describe, expect, it } from 'vitest'

import { billingApi, checkoutKey, naira } from '@/lib/api/billing'
import { api, ApiError } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetBilling, setBillingClock, vatOf } from '@/mocks/data/billing'
import { resetSocial } from '@/mocks/data/social'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'
const TITLE = 'okada-kings'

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

/** Checkout, then the preview's Paystack page answers. */
async function pay(body: Parameters<typeof billingApi.checkout>[0], channel = 'card') {
  const c = await billingApi.checkout(body, checkoutKey())
  return billingApi.verify(c.reference, { outcome: 'success', channel })
}

beforeEach(() => {
  resetAccounts()
  resetSocial()
  resetStudio()
  resetBilling()
  setBillingClock(null)
  localStorage.clear()
})

describe('prices and VAT (D-108)', () => {
  it('include VAT, split by integer half-up', async () => {
    expect(vatOf(150_000)).toBe(10_465) // ₦1,500 at 7.5%: 1,500 × 7.5 / 107.5
    expect(vatOf(0)).toBe(0)
    const o = await billingApi.offers()
    expect(o).toMatchObject({ available: true, currency: 'NGN', prices_include_vat: true })
    for (const p of o.premium) expect(p.vat_kobo).toBe(vatOf(p.price_kobo))
    expect(naira(150_000)).toMatch(/1,500/)
  })
})

describe('premium (D-109)', () => {
  it('needs an account and a key, and pays once per key', async () => {
    expect(
      (await failure(billingApi.checkout({ item: 'premium_monthly' }, checkoutKey()))).status,
    ).toBe(401)
    await signUp('ada@example.com')
    const key = checkoutKey()
    const a = await billingApi.checkout({ item: 'premium_monthly' }, key)
    const b = await billingApi.checkout({ item: 'premium_monthly' }, key)
    expect(b.reference).toBe(a.reference)
    expect(a.authorization_url).toContain(`reference=${a.reference}`)
  })

  it('caps free at 720p with ads; Premium at 1080p with none', async () => {
    await signUp('ada@example.com')
    const free = await api.playback(TITLE)
    expect(free).toMatchObject({ max_height: 720, premium: false })
    expect(Math.max(...free.renditions.map((r) => r.height))).toBeLessThanOrEqual(720)
    expect((await billingApi.me()).ads).toBe(true)
    expect(await billingApi.banner('title')).not.toBeNull()

    const paid = await pay({ item: 'premium_monthly', renew: true })
    expect(paid).toMatchObject({ status: 'success', channel: 'card' })
    expect(paid.vat_kobo).toBe(vatOf(paid.amount_kobo))
    const me = await billingApi.me()
    expect(me).toMatchObject({ premium: true, ads: false, max_height: 1080 })
    expect(me.subscription).toMatchObject({ status: 'active', renews: true })
    const hd = await api.playback(TITLE)
    expect(hd).toMatchObject({ max_height: 1080, premium: true, ad: null })
    expect(await billingApi.banner('title')).toBeNull()
  })

  it('cancels renewal but keeps the period paid for', async () => {
    await signUp('ada@example.com')
    await pay({ item: 'premium_yearly', renew: true })
    const sub = await billingApi.cancel()
    expect(sub).toMatchObject({ status: 'non_renewing', renews: false })
    expect((await billingApi.me()).premium).toBe(true)
  })

  it('declined payments buy nothing', async () => {
    await signUp('ada@example.com')
    const c = await billingApi.checkout({ item: 'premium_monthly' }, checkoutKey())
    const p = await billingApi.verify(c.reference, { outcome: 'failed', channel: 'card' })
    expect(p.status).toBe('failed')
    expect((await billingApi.me()).premium).toBe(false)
  })
})

describe('house ads (D-111)', () => {
  it('play a pre-roll from the start at most every 30 minutes, never in parties', async () => {
    let now = Date.parse('2027-01-10T18:00:00Z')
    setBillingClock(() => now)
    await signUp('ada@example.com')
    // The seeded pre-roll starts paused; editors start it.
    await studioApi.previewRole('admin')
    const pre = (await billingApi.ads()).find((a) => a.placement === 'preroll')!
    await billingApi.updateAd(pre.id, { status: 'active' })
    const first = await api.playback(TITLE)
    expect(first.ad).toMatchObject({ placement: 'preroll', id: pre.id })
    expect(first.ad!.skip_after).toBeLessThanOrEqual(first.ad!.seconds)
    expect((await api.playback(TITLE)).ad).toBeNull()
    now += 31 * 60_000
    expect((await api.playback(TITLE)).ad).not.toBeNull()
  })

  it('count events once per token', async () => {
    await signUp('ada@example.com')
    const ad = (await billingApi.banner('title'))!
    await billingApi.adEvent(ad.token, 'impression')
    await billingApi.adEvent(ad.token, 'impression')
    await studioApi.previewRole('admin')
    const row = (await billingApi.ads()).find((a) => a.id === ad.id)!
    expect(row.last_30_days.impressions).toBe(1)
  })

  it('need a picture before they run', async () => {
    await signUp('ada@example.com')
    await studioApi.previewRole('admin')
    const ad = await billingApi.createAd({
      placement: 'banner',
      name: 'Launch',
      sponsor: 'Afterglow',
      headline: 'New this week',
      click_url: null,
      starts_at: null,
      ends_at: null,
      weight: 1,
      seconds: 6,
      skip_after: 3,
      territories: [],
    })
    expect(ad.status).toBe('draft')
    const err = await failure(billingApi.updateAd(ad.id, { status: 'active' }))
    expect(err).toMatchObject({ status: 409, code: 'AD_IMAGE_REQUIRED' })
  })
})

describe('premieres (D-112)', () => {
  async function premiere(hoursFromNow = -1) {
    await studioApi.previewRole('admin')
    const t = (await studioApi.titles({ q: 'Okada Kings' })).items[0]!
    const start = Date.now() + hoursFromNow * 3600_000
    return billingApi.setPremiere(t.id, {
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + 14 * 86400_000).toISOString(),
      price_kobo: 150_000,
      access_hours: 48,
    })
  }

  it('need a ticket, which Premium does not include', async () => {
    await signUp('ada@example.com')
    expect(await premiere()).toMatchObject({ state: 'live', price_kobo: 150_000 })
    expect((await failure(api.playback(TITLE))).code).toBe('PREMIERE_TICKET_REQUIRED')
    await pay({ item: 'premium_monthly' })
    expect((await failure(api.playback(TITLE))).code).toBe('PREMIERE_TICKET_REQUIRED')
    const access = await billingApi.premiereAccess(TITLE)
    expect(access).toMatchObject({ needs_ticket: true, can_buy: true })
    await pay({ item: 'ticket', title: TITLE }, 'ussd')
    expect((await api.playback(TITLE)).title_id).toBeTruthy()
    expect((await billingApi.me()).tickets.map((t) => t.title_slug)).toContain(TITLE)
    expect(
      (await failure(billingApi.checkout({ item: 'ticket', title: TITLE }, checkoutKey()))).code,
    ).toBe('TICKET_HELD')
  })

  it('are refused before they open', async () => {
    await signUp('ada@example.com')
    await premiere(24)
    expect((await failure(api.playback(TITLE))).code).toBe('PREMIERE_NOT_STARTED')
  })
})

describe('refunds (D-113)', () => {
  it('are for editors, at most what was paid, and can end access', async () => {
    await signUp('ada@example.com')
    const paid = await pay({ item: 'premium_monthly' }, 'bank_transfer')
    expect((await failure(billingApi.payments({}))).status).toBe(403)
    await studioApi.previewRole('admin')
    const row = (await billingApi.payments({})).items.find((p) => p.id === paid.id)!
    expect(row.refundable_kobo).toBe(paid.amount_kobo)
    const tooMuch = await failure(
      billingApi.refund(paid.id, {
        amount_kobo: paid.amount_kobo + 1,
        reason: 'Duplicate',
        end_access: false,
      }),
    )
    expect(tooMuch).toMatchObject({ status: 409, code: 'REFUND_TOO_LARGE' })
    const r = await billingApi.refund(paid.id, { reason: 'Charged twice', end_access: true })
    expect(r).toMatchObject({ amount_kobo: paid.amount_kobo, end_access: true })
    expect((await billingApi.me()).premium).toBe(false)
  })
})
