import { expect, test } from './test'

import { PASSWORD, signUp } from './helpers'

// Producer payouts on the mock (P3): a producer adds a bank account after seeing the bank's
// name for it; an admin prepares last month's draft, reviews it and approves it, and downloads
// a statement and the accountant export. No money moves.

test('a producer adds a bank account, and a change waits 48 hours', async ({ page }) => {
  await signUp(page, { email: 'producer@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as creator' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Payouts' })
    .click()
  await expect(page.getByRole('heading', { name: 'Your earnings' })).toBeVisible()
  const form = page.getByRole('form', { name: 'Add bank account' })
  await form.getByLabel('Bank').selectOption('058')
  await form.getByLabel(/Account number/).fill('0123456789')
  await form.getByRole('button', { name: 'Check account' }).click()
  await expect(form.getByRole('status')).toContainText('belongs to')
  await form.getByLabel(/Your Afterglow password/).fill(PASSWORD)
  await form.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByText('Account saved')).toBeVisible()
  await expect(page.getByText('Guaranty Trust Bank ···· 6789')).toBeVisible()

  await page.getByRole('button', { name: 'Change bank account' }).click()
  const change = page.getByRole('form', { name: 'Change bank account' })
  await change.getByLabel('Bank').selectOption('057')
  await change.getByLabel(/Account number/).fill('0987654321')
  await change.getByRole('button', { name: 'Check account' }).click()
  await change.getByLabel(/Your Afterglow password/).fill(PASSWORD)
  await change.getByRole('button', { name: 'Request the change' }).click()
  await expect(page.getByText(/after 48 hours/).first()).toBeVisible()
  await expect(page.getByText('Change waiting')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel this change' }).click()
  await expect(page.getByText('The change is cancelled')).toBeVisible()
  await expect(page.getByText('Change waiting')).toHaveCount(0)
})

test('an admin reviews and approves last month, then downloads statements', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'finance@example.com', name: 'Admin', next: '/studio/payouts' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await expect(page.getByRole('heading', { name: 'Producer payouts' })).toBeVisible()

  // The month before was paid already; its statement downloads as a PDF.
  const runs = page.getByRole('list', { name: 'Payout runs' })
  await runs.getByRole('button').first().click()
  const paid = page.getByRole('region', { name: /Payout run/ })
  const pdf = page.waitForEvent('download')
  await paid.getByRole('button', { name: 'Statement PDF' }).first().click()
  expect((await pdf).suggestedFilename()).toMatch(/^afterglow-statement-.+\.pdf$/)
  await runs.getByRole('button').first().click()

  const form = page.getByRole('form', { name: 'Prepare a payout run' })
  await form.getByRole('button', { name: 'Prepare draft' }).click()
  const draft = page.getByRole('region', { name: /Payout run/ })
  await expect(draft).toContainText('(draft)')
  // A draft can be thrown away and prepared again.
  await draft.getByRole('button', { name: 'Discard draft' }).click()
  await expect(page.getByText('Draft discarded.')).toBeVisible()
  await expect(draft).toHaveCount(0)
  await form.getByRole('button', { name: 'Prepare draft' }).click()
  await expect(draft).toContainText('(draft)')
  await expect(draft).toContainText('Pool to split')
  await expect(draft.getByRole('list', { name: 'Producers' })).toContainText('Ada Okafor Films')
  const approve = draft.getByRole('button', { name: /Approve and pay/ })
  await expect(approve).toBeDisabled()
  await draft.getByRole('checkbox').check()
  await approve.click()
  await expect(draft).toContainText('Approved. Transfers are on their way')
  await expect(draft.getByText('Paid', { exact: true }).first()).toBeVisible()

  const csv = page.waitForEvent('download')
  await form.getByRole('button', { name: 'Accountant export (CSV)' }).click()
  expect((await csv).suggestedFilename()).toBe('afterglow-payouts.csv')

  // Ad revenue for a month already paid is refused.
  await page.getByRole('tab', { name: 'Ad revenue' }).click()
  const ads = page.getByRole('form', { name: 'Record ad revenue' })
  await ads.getByLabel('Sponsor').fill('Kola Drinks')
  await ads.getByLabel(/Amount received/).fill('10750')
  await ads.getByRole('button', { name: 'Add to the pool' }).click()
  await expect(ads.getByRole('alert')).toContainText('already been paid out')

  await page.getByRole('tab', { name: 'Suspicious viewing' }).click()
  await expect(page.getByRole('list', { name: 'Flagged viewing' })).toContainText(
    'Automated browser',
  )
})
