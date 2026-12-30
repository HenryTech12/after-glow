// Producer trust on the mock (P4, D-122 to D-127): the same contract as the API, so the preview
// behaves like the real thing.
import { beforeEach, describe, expect, it } from 'vitest'

import { billingApi, checkoutKey } from '@/lib/api/billing'
import { api, ApiError } from '@/lib/api/client'
import { protectionApi } from '@/lib/api/protection'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetBilling, setBillingClock } from '@/mocks/data/billing'
import { keyOf, platformOf, resetProtection } from '@/mocks/data/protection'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'
const TITLE = 'okada-kings'
const CODE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/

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

async function signIn(email: string) {
  await api.logout().catch(() => undefined)
  await api.login({ email, password: PASSWORD })
}

async function titleId() {
  return (await studioApi.titles({ q: 'Okada Kings' })).items[0]!.id
}

/** An admin opens a premiere of Okada Kings that is live now. */
async function livePremiere() {
  await studioApi.previewRole('admin')
  const start = Date.now() - 3600_000
  await billingApi.setPremiere(await titleId(), {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(start + 14 * 86400_000).toISOString(),
    price_kobo: 150_000,
    access_hours: 48,
  })
}

async function buyTicket() {
  const c = await billingApi.checkout({ item: 'ticket', title: TITLE }, checkoutKey())
  await billingApi.verify(c.reference, { outcome: 'success', channel: 'card' })
}

beforeEach(() => {
  resetAccounts()
  resetStudio()
  resetBilling()
  resetProtection()
  setBillingClock(null)
  localStorage.clear()
})

describe('session watermark (D-122)', () => {
  it('marks premiere sessions and traces them for admins only', async () => {
    await signUp('admin@example.com', 'Admin')
    await livePremiere()
    await signUp('viewer@example.com', 'Vic')
    await buyTicket()
    const session = await api.playback(TITLE)
    expect(session.watermark).toMatch(CODE)
    // Each session gets its own code.
    expect((await api.playback(TITLE)).watermark).not.toBe(session.watermark)

    expect((await failure(protectionApi.trace(session.watermark!))).status).toBe(403)
    await signIn('admin@example.com')
    const found = await protectionApi.trace(session.watermark!.toLowerCase().replace('-', ' '))
    expect(found).toMatchObject({ code: session.watermark, reason: 'premiere' })
    expect(found.session.id).toBe(session.session_id)
    expect(found.account).toMatchObject({ email: 'viewer@example.com', premiere_blocked: false })
    expect((await failure(protectionApi.trace('ABCD-EFG1'))).code).toBe('WATERMARK_CODE_INVALID')
    expect((await failure(protectionApi.trace('ABCD-EFGH'))).code).toBe('WATERMARK_CODE_NOT_FOUND')
  })

  it('leaves ordinary titles unmarked unless the producer protects them', async () => {
    await signUp('ada@example.com')
    expect((await api.playback(TITLE)).watermark ?? null).toBeNull()
    await studioApi.previewRole('admin')
    const id = await titleId()
    expect(await protectionApi.titleProtection(id)).toMatchObject({ watermark_always: false })
    await protectionApi.setTitleProtection(id, true)
    expect((await api.playback(TITLE)).watermark).toMatch(CODE)
    // Guests too: the code is tied to the session, not to a person.
    await api.logout()
    expect((await api.playback(TITLE)).watermark).toMatch(CODE)
  })
})

describe('block and suspend (D-123)', () => {
  it('blocks premieres, suspends, signs out and can be lifted; staff are protected', async () => {
    await signUp('admin@example.com', 'Admin')
    await livePremiere()
    await signUp('viewer@example.com', 'Vic')
    await buyTicket()
    const code = (await api.playback(TITLE)).watermark!
    await signIn('admin@example.com')
    const { account } = await protectionApi.trace(code)
    expect(
      (
        await failure(
          protectionApi.restrict(account!.id, {
            block_premieres: false,
            suspend: false,
            reason: 'leak',
          }),
        )
      ).code,
    ).toBe('NOTHING_TO_DO')

    const blocked = await protectionApi.restrict(account!.id, {
      block_premieres: true,
      suspend: false,
      reason: 'Leaked a premiere',
      code,
    })
    expect(blocked).toMatchObject({ premiere_blocked: true, suspended_at: null })
    await signIn('viewer@example.com')
    expect((await failure(api.playback(TITLE))).code).toBe('PREMIERE_BLOCKED')

    await signIn('admin@example.com')
    const suspended = await protectionApi.restrict(account!.id, {
      block_premieres: true,
      suspend: true,
      reason: 'Leaked a premiere',
      code,
    })
    expect(suspended.suspended_at).toBeTruthy()
    expect(
      (await failure(api.login({ email: 'viewer@example.com', password: PASSWORD }))).code,
    ).toBe('ACCOUNT_SUSPENDED')

    await signIn('admin@example.com')
    const me = (await api.session()).user!.id
    expect(
      (
        await failure(
          protectionApi.restrict(me, { block_premieres: true, suspend: true, reason: 'test' }),
        )
      ).code,
    ).toBe('CANNOT_RESTRICT_SELF')
    const lifted = await protectionApi.lift(account!.id, { premieres: true, suspension: true })
    expect(lifted).toMatchObject({ premiere_blocked: false, suspended_at: null })
    await signIn('viewer@example.com')
    expect((await api.playback(TITLE)).watermark).toMatch(CODE)
  })
})

describe('appeals (D-128)', () => {
  async function appealLink(email: string): Promise<string> {
    const mail = (await api.previewOutbox(email)).items.find((m) => m.link.includes('/appeal?'))
    expect(mail).toBeTruthy()
    return new URL(mail!.link, 'http://x').searchParams.get('token')!
  }

  it('lets a suspended holder appeal by link and an admin decide it', async () => {
    await signUp('admin@example.com', 'Admin')
    await livePremiere()
    await signUp('viewer@example.com', 'Vic')
    await buyTicket()
    const code = (await api.playback(TITLE)).watermark!
    await signIn('admin@example.com')
    const { account } = await protectionApi.trace(code)
    await protectionApi.restrict(account!.id, {
      block_premieres: true,
      suspend: true,
      reason: 'A premiere watched on this account was shared online.',
      code,
    })
    const token = await appealLink('viewer@example.com')
    await api.logout()

    // Signed out (a suspended holder can't sign in), the link shows what was done and why.
    const view = await protectionApi.appeal(token)
    expect(view).toMatchObject({ status: 'invited', suspended: true, premieres: true })
    expect(view).not.toHaveProperty('email')
    expect((await failure(protectionApi.sendAppeal(token, 'too short'))).code).toBe(
      'VALIDATION_ERROR',
    )
    const sent = await protectionApi.sendAppeal(token, 'My cousin borrowed my phone that night.')
    expect(sent.status).toBe('open')
    expect(
      (await failure(protectionApi.sendAppeal(token, 'My cousin borrowed my phone that night.')))
        .code,
    ).toBe('APPEAL_ALREADY_SENT')
    expect((await failure(protectionApi.appeal('nope'))).code).toBe('APPEAL_LINK_INVALID')

    // Only admins see and decide appeals.
    await signUp('creator@example.com', 'Cee')
    await studioApi.previewRole('creator')
    expect((await failure(protectionApi.appeals('open'))).status).toBe(403)

    await signIn('admin@example.com')
    const queue = await protectionApi.appeals('open')
    expect(queue.open).toBe(1)
    const a = queue.items[0]!
    expect(a).toMatchObject({ still_suspended: true, still_blocked: true, code })
    expect((await failure(protectionApi.decideAppeal(a.id, 'overturned', ''))).code).toBe(
      'VALIDATION_ERROR',
    )
    const done = await protectionApi.decideAppeal(a.id, 'overturned', 'Thanks for explaining.')
    expect(done).toMatchObject({
      status: 'overturned',
      still_suspended: false,
      still_blocked: false,
    })
    expect((await failure(protectionApi.decideAppeal(a.id, 'upheld', 'abc'))).code).toBe(
      'APPEAL_DECIDED',
    )
    expect((await protectionApi.appeals('decided')).items.map((x) => x.status)).toEqual([
      'overturned',
    ])
    expect((await protectionApi.appeal(token)).status).toBe('overturned')
    const outcome = (await api.previewOutbox('viewer@example.com')).items[0]!
    expect(outcome.subject).toMatch(/restriction lifted/)
    await signIn('viewer@example.com')
    expect((await api.session()).user?.email).toBe('viewer@example.com')
  })
})

describe('reports and takedowns (D-124, D-125)', () => {
  it('counts one report per account per copy, under any spelling of the link', async () => {
    expect(keyOf('https://youtu.be/abc123?si=x')).toBe(
      keyOf('https://m.youtube.com/watch?v=abc123&utm_source=wa'),
    )
    expect(keyOf('https://www.youtube.com/shorts/abc123')).toBe(
      keyOf('https://youtube.com/watch?v=abc123'),
    )
    expect(platformOf('https://t.me/films/12')).toBe('telegram')
    expect(platformOf('https://vm.tiktok.com/x')).toBe('tiktok')
    expect(platformOf('https://pirate.example/film')).toBe('website')

    const id = (await api.title(TITLE)).id
    expect(
      (await failure(protectionApi.report({ title_id: id, url: 'https://youtu.be/abc123' })))
        .status,
    ).toBe(401)
    await signUp('ada@example.com')
    expect((await failure(protectionApi.report({ title_id: id, url: 'not a link' }))).code).toBe(
      'LINK_INVALID',
    )
    expect(
      await protectionApi.report({ title_id: id, url: 'https://youtu.be/abc123' }),
    ).toMatchObject({ platform: 'youtube' })
    await protectionApi.report({ title_id: id, url: 'https://www.youtube.com/watch?v=abc123&t=5' })
    await signUp('bola@example.com', 'Bola')
    await protectionApi.report({ title_id: id, url: 'https://m.youtube.com/watch?v=abc123' })

    expect((await failure(protectionApi.takedowns())).status).toBe(403)
    await studioApi.previewRole('admin')
    const page = await protectionApi.takedowns({ platform: 'youtube' })
    const c = page.items.find((x) => x.url.includes('abc123'))!
    expect(c).toMatchObject({ reports: 2, status: 'new', source: 'viewer' })
  })

  it('tracks status and dates, drafts notices for review, and reopens a copy that returns', async () => {
    await signUp('ada@example.com')
    await studioApi.previewRole('admin')
    const c = await protectionApi.requestTakedown({
      title_id: await titleId(),
      url: 'https://t.me/films/12',
    })
    expect(c).toMatchObject({ platform: 'telegram', source: 'staff', status: 'new' })
    const notice = await protectionApi.notice(c.id)
    expect(notice.body.startsWith('DRAFT: to be reviewed by counsel')).toBe(true)
    expect(notice.where_to_send).toContain('dmca@telegram.org')
    await protectionApi.noticeCopied(c.id)
    const sent = await protectionApi.setStatus(c.id, 'notice_sent', 'Emailed')
    expect(sent.notice_sent_at).toBeTruthy()
    const removed = await protectionApi.setStatus(c.id, 'removed')
    expect(removed.removed_at && removed.closed_at).toBeTruthy()
    expect(removed.events.map((e) => e.kind)).toEqual(['opened', 'notice', 'status', 'status'])
    expect((await protectionApi.takedowns()).items.some((x) => x.id === c.id)).toBe(false)
    const again = await protectionApi.requestTakedown({
      title_id: await titleId(),
      url: 'https://www.t.me/films/12/',
    })
    expect(again).toMatchObject({ id: c.id, status: 'new', closed_at: null })
  })

  it('lets producers ask and follow, but only staff change a case', async () => {
    await signUp('maker@example.com', 'Maker')
    await studioApi.previewRole('creator')
    expect(
      (
        await failure(
          protectionApi.requestTakedown({
            title_id: await titleId().catch(() => 'okada'),
            url: 'https://pirate.example/x',
          }),
        )
      ).status,
    ).toBe(404)
    expect((await protectionApi.takedowns()).items).toEqual([])
    expect((await failure(protectionApi.monitor())).status).toBe(403)
  })
})

describe('YouTube suspects (D-126)', () => {
  it('are reviewed by hand; the preview has no key, so the search is off', async () => {
    await signUp('ada@example.com')
    await studioApi.previewRole('admin')
    expect(await protectionApi.monitor()).toMatchObject({ enabled: false })
    expect((await failure(protectionApi.runMonitor())).code).toBe('MONITOR_OFF')
    const [hit] = (await protectionApi.hits('new')).items
    const opened = await protectionApi.openCase(hit!.id)
    expect(opened).toMatchObject({ status: 'case_opened' })
    expect((await failure(protectionApi.dismissHit(hit!.id))).code).toBe('MONITOR_HIT_REVIEWED')
    const c = await protectionApi.takedown(opened.case_id!)
    expect(c).toMatchObject({ source: 'monitor', platform: 'youtube' })
  })
})
