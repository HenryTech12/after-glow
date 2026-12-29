import { expect, test } from './test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Payments on the real API (D-107 to D-113) with the Paystack test stand-in: the browser goes to
// the stand-in's checkout page and back, and the purchase lands only after the API has checked
// it with "Paystack" (webhook or verify). Then an editor refunds it.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('buy Premium through Paystack test checkout, then an editor refunds it', async ({
  page,
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.slow()
  const stamp = Date.now().toString(36)
  const payer = `payer-${stamp}@example.com`
  createTestUser(payer, { name: 'Ada' })
  await signInLive(page, payer, '/premium')
  await expect(page.getByText('VAT included').first()).toBeVisible()
  await page.getByRole('button', { name: /Continue to pay/ }).click()

  // The stand-in's page (dev and CI only).
  await expect(page.getByRole('heading', { name: 'Paystack test stand-in' })).toBeVisible()
  await page.getByRole('button', { name: 'Pay', exact: true }).click()
  await expect(page).toHaveURL(/\/billing\/return\?/)
  await expect(page.getByTestId('payment-success')).toContainText('VAT')
  await page.getByRole('link', { name: 'Continue' }).click()
  const membership = page.getByTestId('membership')
  await expect(membership).toContainText('Premium · monthly')
  await expect(membership).toContainText('up to 1080p')

  const editor = `refunds-${stamp}@example.com`
  const secret = newTotpSecret()
  createTestUser(editor, { name: 'Eddie', roles: ['editor'], totpSecret: secret })
  const studio = await browser.newPage()
  await signInStudio(studio, editor, secret)
  await studio
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Payments' })
    .click()
  await studio.getByLabel('Reference or email').fill(payer)
  await studio.getByRole('button', { name: 'Search', exact: true }).click()
  const row = studio.getByRole('list', { name: 'Payments' }).getByRole('listitem').first()
  await expect(row).toContainText(payer)
  await row.getByRole('button', { name: 'Refund' }).click()
  const form = studio.getByRole('form', { name: /Refund / })
  await form.getByLabel('Reason').fill('Live test refund')
  await form.getByRole('button', { name: /^Refund / }).click()
  await expect(row).toContainText('Refund sent')
  await studio.close()

  // The stand-in settles refunds after a second; the refund webhook ends the Premium time.
  await expect(async () => {
    // Already on /settings#membership: goto would only move to the hash, so reload.
    await page.reload()
    await expect(page.getByTestId('membership')).toContainText('Free', { timeout: 2000 })
  }).toPass({ timeout: 30_000 })
})
