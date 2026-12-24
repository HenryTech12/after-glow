import { expect, type Page, test } from '@playwright/test'

// Profile and settings (spec 8.15) against the mock API. Device settings work for guests;
// account settings need a session.

const PASSWORD = 'films4ever'

async function signUp(page: Page) {
  await page.goto('/signup?next=%2Fsettings')
  await page.getByLabel('Your name').fill('Ada')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  // The account is made when the emailed link is opened (D-066); the preview shows the email.
  await page
    .getByRole('region', { name: 'Preview inbox' })
    .getByRole('link', { name: 'Open the link in this email' })
    .click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('button', { name: 'Start watching' }).click()
  await expect(page).toHaveURL(/\/settings$/)
}

test('a guest gets device settings, and subtitle defaults reach the player', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByText('You’re browsing as a guest')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Account' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Notifications' })).toHaveCount(0)

  await page.getByLabel('Default subtitles').selectOption('en')
  await page.getByText('Larger', { exact: true }).click()
  await expect(page.getByTestId('caption-preview')).toHaveClass(/text-3xl/)
  // The accessibility toggle reflects the same setting.
  await expect(page.getByRole('switch', { name: 'Larger subtitles' })).toHaveAttribute(
    'aria-checked',
    'true',
  )

  await page.goto('/watch/okada-kings?t=16')
  await expect(page.getByTestId('player-caption')).toContainText('sample stream', {
    timeout: 20_000,
  })
  await expect(page.getByTestId('player-caption')).toHaveClass(/text-3xl/)
})

test('autoplay settings: the next episode waits, and previews do not play', async ({ page }) => {
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'Play the next episode automatically' }).click()
  await page.getByRole('switch', { name: 'Autoplay previews' }).click()
  await expect(page.getByRole('switch', { name: 'Autoplay previews' })).toHaveAttribute(
    'aria-checked',
    'false',
  )

  await page.goto('/watch/danfo-diaries?t=48')
  const next = page.getByRole('region', { name: 'Next episode' })
  await expect(next).toBeVisible({ timeout: 20_000 })
  await expect(next).toContainText('Autoplay is off')
  await page.waitForTimeout(1500)
  await expect(page).toHaveURL(/\/watch\/danfo-diaries\?t=48$/)

  await page.goto('/title/okada-kings')
  const trailer = page.getByTestId('trailer-video')
  await trailer.scrollIntoViewIfNeeded()
  await expect(page.getByRole('button', { name: 'Play trailer' })).toBeVisible()
  await page.waitForTimeout(1000)
  expect(await trailer.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
})

test('account settings save and survive a reload; privacy starts private', async ({ page }) => {
  await signUp(page)
  await expect(page.getByText('ada@example.com')).toBeVisible()

  const circles = page.getByRole('group', { name: 'How you appear in Movie Circles' })
  await expect(circles.getByLabel(/^Private/)).toBeChecked()
  await expect(
    page.getByRole('group', { name: 'Who can see what you watch' }).getByLabel('Only you'),
  ).toBeChecked()

  const episodesEmail = page.getByRole('checkbox', { name: 'New on your list: Email' })
  await expect(episodesEmail).not.toBeChecked()
  await episodesEmail.check()
  await circles.getByLabel(/^Anonymous/).check()
  await page.getByRole('switch', { name: 'Quiet hours' }).click()
  await page.getByLabel('From').fill('23:00')
  await expect(page.getByRole('status').filter({ hasText: 'Saved' }).first()).toBeVisible()

  await page.reload()
  await expect(page.getByRole('checkbox', { name: 'New on your list: Email' })).toBeChecked()
  await expect(
    page.getByRole('group', { name: 'How you appear in Movie Circles' }).getByLabel(/^Anonymous/),
  ).toBeChecked()
  await expect(page.getByLabel('From')).toHaveValue('23:00')
  // Weekly picks is email only.
  await expect(page.getByRole('checkbox', { name: 'Picked for you: Push' })).toHaveCount(0)
})

test('change password, download data, then delete the account', async ({ page }) => {
  await signUp(page)

  await page.getByLabel('Current password').fill('wrong-pass1')
  await page.getByLabel('New password').fill('newfilms5')
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('Your current password is not right.')).toBeVisible()
  await page.getByLabel('Current password').fill(PASSWORD)
  await page.getByLabel('New password').fill('newfilms5')
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('Password changed.')).toBeVisible()

  await expect(page.getByText('This device')).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download your data' }).click()
  expect((await download).suggestedFilename()).toMatch(/^afterglow-data-\d{4}-\d{2}-\d{2}\.json$/)

  await page.getByRole('button', { name: 'Delete account' }).click()
  const form = page.getByRole('form', { name: 'Delete account' })
  await form.getByLabel(/^Type ada@example.com/).fill('ada@example.com')
  await form.getByLabel('Password').fill('newfilms5')
  await form.getByRole('button', { name: 'Delete account for good' }).click()
  // Deleted after 7 days (D-066); signed out everywhere now.
  await expect(page).toHaveURL(/\/restore\?scheduled=/)
  await expect(page.getByRole('heading', { name: 'Your account will be deleted' })).toBeVisible()
  const scheduled = page.url()
  await expect(page.locator('html')).not.toHaveAttribute('data-signed', '')

  await page.goto('/login')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill('newfilms5')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'set to be deleted' })).toBeVisible()

  // The emailed link keeps it.
  await page.goto(scheduled)
  const inbox = page.getByRole('region', { name: 'Preview inbox' })
  await inbox.getByRole('link', { name: 'Open the link in this email' }).first().click()
  await expect(page.getByRole('heading', { name: 'Your account is safe' })).toBeVisible()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill('newfilms5')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-signed', '')
})
