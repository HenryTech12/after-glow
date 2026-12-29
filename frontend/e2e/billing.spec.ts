import { expect, test } from './test'

import { signUp } from './helpers'

// Monetisation on the mock (P2): Premium through the preview checkout, the membership in
// Settings, a premiere ticket, house ads and a refund in the Studio. No money moves.

test('buy Premium by card, see it in Settings, cancel renewal, and refund it in the Studio', async ({
  page,
}) => {
  test.slow()
  await signUp(page, { email: 'payer@example.com', name: 'Ada', next: '/premium' })
  await expect(page.getByRole('heading', { name: 'Afterglow Premium' })).toBeVisible()
  await expect(page.getByText('VAT included').first()).toBeVisible()
  await page.getByText('Yearly').click()
  await page.getByRole('button', { name: /Continue to pay/ }).click()

  // The preview's stand-in for Paystack's page.
  const checkout = page.getByTestId('preview-checkout')
  await expect(checkout).toContainText('No money moves')
  await checkout.getByRole('button', { name: 'Pay', exact: true }).click()
  await expect(page.getByTestId('payment-success')).toContainText('A receipt is on its way')
  await page.getByRole('link', { name: 'Continue' }).click()

  await expect(page).toHaveURL(/\/settings/)
  const membership = page.getByTestId('membership')
  await expect(membership).toContainText('Premium · yearly')
  await expect(membership).toContainText('No ads · up to 1080p')
  await membership.getByRole('button', { name: 'Cancel renewal' }).click()
  await membership.getByRole('button', { name: 'Yes, cancel' }).click()
  await expect(membership).toContainText('it won’t renew')
  await expect(page.getByRole('list', { name: 'Payments' })).toContainText('Paid')

  // Editors refund it, with a reason, and may end what it bought.
  await page.goto('/studio')
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Payments' })
    .click()
  const row = page.getByRole('list', { name: 'Payments' }).getByRole('listitem').first()
  await expect(row).toContainText('payer@example.com')
  await row.getByRole('button', { name: 'Refund' }).click()
  const form = page.getByRole('form', { name: /Refund / })
  await form.getByLabel('Reason').fill('Bought by mistake')
  await form.getByRole('button', { name: /^Refund / }).click()
  await expect(row).toContainText('Refund sent')
  await expect(row).toContainText('Refunded')

  await page.goto('/settings#membership')
  await expect(page.getByTestId('membership')).toContainText('Free')
})

test('a declined payment buys nothing', async ({ page }) => {
  await signUp(page, { email: 'declined@example.com', name: 'Ada', next: '/premium' })
  await page.getByRole('button', { name: /Continue to pay/ }).click()
  await page.getByTestId('preview-checkout').getByRole('button', { name: 'Decline' }).click()
  await expect(page.getByTestId('payment-failed')).toContainText('nothing was charged')
})

test('a premiere needs a ticket, bought on the title page', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'fan@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Titles' })
    .click()
  await page.getByRole('link', { name: 'Okada Kings' }).first().click()
  await page.getByRole('tab', { name: 'Premiere' }).click()
  const form = page.getByRole('form', { name: 'Premiere' })
  const now = new Date(Date.now() - 3600_000 - new Date().getTimezoneOffset() * 60_000)
  await form.getByLabel('Opens').fill(now.toISOString().slice(0, 16))
  await form.getByLabel(/Ticket price/).fill('1500')
  await form.getByRole('button', { name: 'Set up premiere' }).click()
  await expect(form).toContainText('Running now')

  await page.goto('/watch/okada-kings')
  await expect(page.getByRole('heading', { name: 'This title is premiering' })).toBeVisible()

  await page.goto('/title/okada-kings')
  const premiere = page.getByTestId('premiere')
  await expect(premiere).toContainText('Premium doesn’t include premieres')
  await premiere.getByRole('button', { name: /Get a ticket/ }).click()
  const checkout = page.getByTestId('preview-checkout')
  await checkout.getByLabel('USSD').check()
  await checkout.getByRole('button', { name: 'Pay', exact: true }).click()
  await expect(page.getByTestId('payment-success')).toBeVisible()
  await page.getByRole('link', { name: 'Continue' }).click()
  await expect(page).toHaveURL(/\/title\/okada-kings/)
  await expect(page.getByTestId('premiere')).toContainText('Your ticket lasts until')
})

test('the free tier gets a skippable house pre-roll before the film, never Premium', async ({
  page,
}) => {
  test.slow()
  await signUp(page, { email: 'viewer@example.com', name: 'Ada', next: '/studio/ads' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await expect(page.getByRole('heading', { name: 'Ads', level: 1 })).toBeVisible()
  const pre = page
    .getByRole('region', { name: /Pre-roll/ })
    .getByTestId('studio-ad')
    .first()
  await pre.getByRole('button', { name: 'Start running' }).click()
  await expect(pre).toContainText('Running')

  await page.goto('/watch/okada-kings')
  const ad = page.getByTestId('preroll')
  await expect(ad).toBeVisible()
  await expect(ad.getByRole('button', { name: /Skip in/ })).toBeDisabled()
  await expect(ad.getByRole('button', { name: 'Skip ad' })).toBeEnabled({ timeout: 8000 })
  await ad.getByRole('button', { name: 'Skip ad' }).click()
  await expect(ad).toHaveCount(0)
  await expect(page.locator('video')).toBeAttached()

  await page.goto('/studio/ads')
  await expect(pre).toContainText('1 skipped')
})
