import { expect, test } from './test'

import {
  LIVE,
  PASSWORD,
  createTestUser,
  newTotpSecret,
  signInLive,
  signInStudio,
} from './live-helpers'

// Producer payouts on the real API (D-114 to D-121) with the Paystack test stand-in: a producer's
// account is checked with "Paystack" (account resolve) before it is saved; an admin prepares
// last month's draft, sees it, downloads the accountant export and discards the draft (approval
// and transfers are covered by the backend tests, against the same stand-in).
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('a producer adds a bank account checked with the stand-in', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `payee-${Date.now().toString(36)}@example.com`
  createTestUser(email, { name: 'Pat', roles: ['creator'] })
  await signInLive(page, email, '/studio/payouts')
  await expect(page.getByRole('heading', { name: 'Your earnings' })).toBeVisible()
  const form = page.getByRole('form', { name: 'Add bank account' })
  await form.getByLabel('Bank').selectOption('058')
  await form.getByLabel(/Account number/).fill('0123450000')
  await form.getByRole('button', { name: 'Check account' }).click()
  await expect(form.getByRole('alert')).toBeVisible()

  await form.getByLabel(/Account number/).fill('0123456789')
  await form.getByRole('button', { name: 'Check account' }).click()
  // The name comes from the stand-in, so the live API answered (the mock names producers).
  await expect(form.getByRole('status')).toContainText('STAND-IN ACCOUNT 6789')
  await form.getByLabel(/Your Afterglow password/).fill(PASSWORD)
  await form.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Guaranty Trust Bank ···· 6789')).toBeVisible()
  await expect(page.getByText(/No statements yet/)).toBeVisible()
})

test('an admin prepares a draft, exports, and discards it', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `payouts-${Date.now().toString(36)}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Fola', roles: ['admin'], totpSecret: secret })
  await signInStudio(page, email, secret)
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Payouts' })
    .click()
  await expect(page.getByRole('heading', { name: 'Producer payouts' })).toBeVisible()
  const form = page.getByRole('form', { name: 'Prepare a payout run' })
  const prepared = page.waitForResponse(
    (r) => r.url() === `${LIVE}/api/v1/studio/payouts/runs` && r.request().method() === 'POST',
  )
  await form.getByRole('button', { name: 'Prepare draft' }).click()
  expect((await prepared).status()).toBe(201)
  const draft = page.getByRole('region', { name: /Payout run/ })
  await expect(draft).toContainText('(draft)')
  await expect(draft).toContainText('Pool to split')

  const csv = page.waitForEvent('download')
  await form.getByRole('button', { name: 'Accountant export (CSV)' }).click()
  expect((await csv).suggestedFilename()).toBe('afterglow-payouts.csv')

  await draft.getByRole('button', { name: 'Discard draft' }).click()
  await expect(page.getByText('Draft discarded.')).toBeVisible()
})
