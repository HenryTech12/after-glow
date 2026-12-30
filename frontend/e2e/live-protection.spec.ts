import { expect, test } from './test'

import {
  LIVE,
  PASSWORD,
  createTestUser,
  linkFromEmail,
  newTotpSecret,
  signInLive,
  signInStudio,
} from './live-helpers'

// Producer trust on the real API (D-122 to D-127): a viewer reports a pirated copy from the
// title page; an admin finds the case in the queue, drafts the notice (marked for counsel) and
// marks it sent; the leak trace refuses a code no session had; the YouTube search reports that
// it is off without a key; a title's watermark can be switched on and off. Tracing a real
// session and the one-click block and suspend run in the backend tests, which play a premiere.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('a report becomes a case that an admin takes to a notice', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.slow()
  const run = Date.now().toString(36)
  const viewer = `reporter-${run}@example.com`
  createTestUser(viewer, { name: 'Bola' })
  await signInLive(page, viewer, '/title/okada-kings')
  const open = page.getByRole('button', { name: 'Report a pirated copy' })
  await expect(async () => {
    await page.mouse.wheel(0, 4000)
    await expect(open).toBeVisible({ timeout: 1000 })
  }).toPass()
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Report a pirated copy' })
  const link = `https://t.me/leaks_${run}/12`
  await dialog.getByLabel('Link to the copy').fill(link)
  await dialog.getByRole('button', { name: 'Send report' }).click()
  await expect(dialog.getByRole('status')).toContainText('added it to the case')

  const admin = `trust-${run}@example.com`
  const secret = newTotpSecret()
  createTestUser(admin, { name: 'Fola', roles: ['admin'], totpSecret: secret })
  await page.context().clearCookies()
  await signInStudio(page, admin, secret)
  await page.goto('/studio/protection')

  await page.getByLabel('Code seen in the copy').fill('QX7M-RK4Z')
  await page.getByRole('button', { name: 'Trace' }).click()
  await expect(page.getByText(/No session had that code/)).toBeVisible()

  await page.getByRole('tab', { name: 'Takedowns' }).click()
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('telegram')
  await page.getByRole('row').filter({ hasText: 'Viewer report' }).first().waitFor()
  // Newest first: this run's report is the top Telegram case.
  await page
    .getByRole('row')
    .filter({ hasText: 'Viewer report' })
    .first()
    .getByRole('button')
    .click()
  const kase = page.getByRole('region', { name: 'Case' })
  await expect(kase).toContainText(link)
  await page.getByRole('button', { name: 'Prepare the notice' }).click()
  const notice = page.getByRole('region', { name: 'Notice draft' })
  await expect(notice).toContainText('DRAFT: to be reviewed by counsel')
  await expect(notice).toContainText(link)
  await kase.getByRole('button', { name: 'Notice sent' }).click()
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Status: Notice sent')

  await page.getByRole('tab', { name: 'YouTube suspects' }).click()
  await expect(page.getByText('The YouTube search is off')).toBeVisible()
})

test('an editor switches a title’s watermark on and off', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `marks-${Date.now().toString(36)}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Ede', roles: ['editor'], totpSecret: secret })
  await signInStudio(page, email, secret)
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Titles' })
    .click()
  await page.getByRole('link', { name: 'Okada Kings' }).first().click()
  await page.getByRole('tab', { name: 'Protection' }).click()
  const toggle = page.getByLabel(/Watermark every viewing/)
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await page.reload()
  await page.getByRole('tab', { name: 'Protection' }).click()
  await expect(page.getByLabel(/Watermark every viewing/)).toBeChecked()
  // Off again, so other live tests play the title as before.
  await page.getByLabel(/Watermark every viewing/).click()
  await expect(page.getByLabel(/Watermark every viewing/)).not.toBeChecked()
})

test('a suspended holder appeals by the emailed link; an admin overturns it', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.slow()
  const run = Date.now().toString(36)
  const holder = `appealer-${run}@example.com`
  const holderId = createTestUser(holder, { name: 'Kemi' })
  const admin = `judge-${run}@example.com`
  const secret = newTotpSecret()
  createTestUser(admin, { name: 'Dayo', roles: ['admin'], totpSecret: secret })
  await signInStudio(page, admin, secret)
  await page.goto('/studio/protection')
  // The restriction a trace leads to, sent the way the account panel sends it.
  const status = await page.evaluate(
    async ([api, id]) => {
      const s = await fetch(`${api}/api/v1/auth/session`, { credentials: 'include' })
      const r = await fetch(`${api}/api/v1/studio/protection/accounts/${id}/restrict`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': s.headers.get('x-csrf-token') ?? '',
        },
        body: JSON.stringify({ reason: 'A premiere watched here was shared online.' }),
      })
      return r.status
    },
    [LIVE!, holderId] as const,
  )
  expect(status).toBe(200)

  const link = await linkFromEmail(holder, /Changes to your/)
  expect(link).toMatch(/^\/appeal\?token=/)
  const other = await page.context().browser()!.newPage()
  await other.goto(link)
  await expect(other.getByText('A premiere watched here was shared online.')).toBeVisible()
  await other.getByLabel('Your appeal').fill('I was travelling; my account password leaked.')
  await other.getByRole('button', { name: 'Send my appeal' }).click()
  await expect(other.getByRole('heading', { name: 'We have your appeal' })).toBeVisible()

  await page.getByRole('tab', { name: 'Appeals' }).click()
  const card = page.getByRole('region', { name: 'Appeal from Kemi' })
  await expect(card).toContainText('my account password leaked')
  await card.getByLabel(/Note to the holder/).fill('Thanks. Please change your password.')
  await card.getByRole('button', { name: 'Overturn and lift' }).click()
  await expect(card).toHaveCount(0)
  await linkFromEmail(holder, /restriction lifted/)

  // Reinstated: the holder can sign in again.
  const r = await other.request.post(`${LIVE}/api/v1/auth/login`, {
    data: { email: holder, password: PASSWORD },
    headers: { Origin: new URL(other.url()).origin },
  })
  expect(r.status()).toBe(200)
  await other.close()
})
