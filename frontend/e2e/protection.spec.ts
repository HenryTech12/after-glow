import { expect, test } from './test'

import { signUp } from './helpers'

// Producer trust on the mock (P4): a protected title's player shows a session code that an
// admin traces in Studio; a viewer reports a pirated copy and staff work the case; a YouTube
// suspect becomes a case. Nothing is sent to any platform.

test('a protected title shows a moving code that traces to the session', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'owner@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Titles' })
    .click()
  await page.getByRole('link', { name: 'Okada Kings' }).first().click()
  await page.getByRole('tab', { name: 'Protection' }).click()
  const toggle = page.getByLabel(/Watermark every viewing/)
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('Watermark on for every viewing.')).toBeVisible()

  await page.goto('/watch/okada-kings')
  const mark = page.getByTestId('watermark')
  await expect(mark).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  // Hidden from screen readers, and never in the way of the controls.
  await expect(page.locator('[aria-hidden="true"]').filter({ has: mark })).toHaveCSS(
    'pointer-events',
    'none',
  )
  const code = (await mark.textContent())!

  await page.goto('/studio/protection')
  await page.getByLabel('Code seen in the copy').fill(code.toLowerCase())
  await page.getByRole('button', { name: 'Trace' }).click()
  const result = page.getByRole('region', { name: 'Trace result' })
  await expect(result).toContainText(code)
  await expect(result).toContainText('owner@example.com')
  await expect(result).toContainText('a title its producer protects')
})

test('a viewer reports a pirated copy and staff take it to a notice', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'fan@example.com', name: 'Bola', next: '/title/okada-kings' })
  const open = page.getByRole('button', { name: 'Report a pirated copy' })
  await expect(async () => {
    await page.mouse.wheel(0, 4000)
    await expect(open).toBeVisible({ timeout: 1000 })
  }).toPass()
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Report a pirated copy' })
  await dialog.getByLabel('Link to the copy').fill('not a link')
  await dialog.getByRole('button', { name: 'Send report' }).click()
  await expect(dialog.getByRole('alert')).toContainText('starting with https://')
  await dialog.getByLabel('Link to the copy').fill('https://t.me/sample_leaks/77')
  await dialog.getByRole('button', { name: 'Send report' }).click()
  await expect(dialog.getByRole('status')).toContainText('added it to the case')
  await dialog.getByRole('button', { name: 'Done' }).click()

  await page.goto('/studio/protection')
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page.getByRole('tab', { name: 'Takedowns' }).click()
  await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('telegram')
  // Once the filter applies, only the Telegram copy is left from this viewer's report.
  const row = page.getByRole('row').filter({ hasText: 'Viewer report' })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Telegram')
  await row.getByRole('button', { name: 'Okada Kings' }).click()
  const kase = page.getByRole('region', { name: 'Case' })
  await expect(kase).toContainText('https://t.me/sample_leaks/77')
  await page.getByRole('button', { name: 'Prepare the notice' }).click()
  const notice = page.getByRole('region', { name: 'Notice draft' })
  await expect(notice).toContainText('DRAFT: to be reviewed by counsel')
  await expect(notice).toContainText('dmca@telegram.org')
  await kase.getByRole('button', { name: 'Notice sent' }).click()
  await expect(kase).toContainText(/Notice sent\s*\S/)
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Status: Notice sent')
})

test('a YouTube suspect is reviewed by hand and becomes a case', async ({ page }) => {
  await signUp(page, { email: 'staff@example.com', name: 'Ada', next: '/studio/protection' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page.getByRole('tab', { name: 'YouTube suspects' }).click()
  await expect(page.getByText('The YouTube search is off')).toBeVisible()
  await page.getByRole('button', { name: 'Run now' }).click()
  await expect(page.getByText('Set YOUTUBE_API_KEY to turn on the YouTube search.')).toBeVisible()
  await page.getByRole('button', { name: 'Open a case' }).first().click()
  await expect(page.getByText('Case opened in Takedowns.')).toBeVisible()
  await expect(page.getByText('No suspects here.')).toBeVisible()
})

test('a suspended holder appeals from the email link and an admin overturns it', async ({
  page,
}) => {
  test.slow()
  await signUp(page, { email: 'root@example.com', name: 'Root', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  // The role is saved by a request: wait for Studio to open before reloading, or a slow
  // machine reloads first and the page has no role.
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeVisible()
  await page.goto('/studio/protection')
  await page.getByLabel('Code seen in the copy').fill('QX7M-RK42')
  await page.getByRole('button', { name: 'Trace' }).click()
  await expect(page.getByRole('region', { name: 'Trace result' })).toContainText(
    'tunde.sample@example.com',
  )
  await page.getByRole('button', { name: 'Block from premieres and suspend' }).click()
  await expect(page.getByText(/emailed the reason with a link to appeal/)).toBeVisible()

  // The preview has no mail server: take the link the mock "emailed".
  const token = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('afterglow-mock-protection') ?? '{}') as {
      appeals?: { token: string; status: string }[]
    }
    return db.appeals?.find((a) => a.status === 'invited')?.token ?? ''
  })
  expect(token).not.toBe('')
  await page.goto(`/appeal?token=${token}`)
  await expect(page.getByRole('heading', { name: 'Appeal a decision' })).toBeVisible()
  await expect(page.getByText('Your account was suspended and barred from premieres')).toBeVisible()
  const send = page.getByRole('button', { name: 'Send my appeal' })
  await expect(send).toBeDisabled()
  await page.getByLabel('Your appeal').fill('Someone borrowed my phone at the premiere.')
  await send.click()
  await expect(page.getByRole('heading', { name: 'We have your appeal' })).toBeVisible()

  await page.goto('/studio/protection')
  await page.getByRole('tab', { name: 'Appeals' }).click()
  const card = page.getByRole('region', { name: 'Appeal from Tunde (sample)' })
  await expect(card).toContainText('Someone borrowed my phone')
  await expect(card).toContainText('suspended, barred from premieres')
  await card.getByLabel(/Note to the holder/).fill('Thanks for explaining.')
  await card.getByRole('button', { name: 'Overturn and lift' }).click()
  await expect(page.getByText('No appeals are waiting.')).toBeVisible()
  await page.getByLabel('Show').selectOption('decided')
  await expect(card).toContainText('No restriction in place')

  await page.goto(`/appeal?token=${token}`)
  await expect(page.getByRole('heading', { name: 'Your appeal was decided' })).toBeVisible()
})
