import { signUp } from './helpers'
import { expect, type Page, test } from './test'

// Increment 12 against the mock API (D-142 to D-146): the notification centre reads nothing on
// open and has "Mark all as read"; push asks the browser nothing until a click, with the iPhone
// Home Screen hint; the email preference centre works from an email's link, signed out; "This
// wasn't me" signs out only when its button is pressed.

/** The signed-in viewer's mock user id (the preview has no mail server to carry a link). */
function viewerId(page: Page) {
  return page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem('afterglow:mock-api:v1') ?? '{}') as {
      session?: { user_id: string } | null
    }
    return db.session?.user_id ?? ''
  })
}

test('the notification centre: unread count, nothing read on open, mark all as read', async ({
  page,
}) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/notifications' })
  await page.goto('/notifications')
  const count = page.getByText(/^\d+ unread$/)
  await expect(count).toBeVisible()
  const before = Number((await count.textContent())?.split(' ')[0])
  expect(before).toBeGreaterThan(0)
  await page.reload()
  // Opening the centre read nothing.
  await expect(page.getByText(`${before} unread`)).toBeVisible()
  await page.getByRole('button', { name: 'Mark all as read' }).click()
  await expect(page.getByText('All read')).toBeVisible()
  await page.reload()
  await expect(page.getByText('All read')).toBeVisible()
})

test('push asks nothing before a click; settings offer it per browser', async ({ page }) => {
  await page.addInitScript(() => {
    // Headless Chromium reports "denied"; a site the person has not been asked about is "default".
    Object.defineProperty(Notification, 'permission', { get: () => 'default' })
    const w = window as unknown as { __asked: number }
    w.__asked = 0
    const original = Notification.requestPermission.bind(Notification)
    Notification.requestPermission = (() => {
      w.__asked += 1
      return original()
    }) as typeof Notification.requestPermission
  })
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/settings' })
  await page.goto('/settings#notifications')
  const push = page.getByTestId('push-settings')
  await expect(push.getByRole('button', { name: 'Turn on push in this browser' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Push' })).toBeVisible()
  await expect(page.getByText('Group posts', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0)
})

test.describe('on an iPhone that has not installed Afterglow', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  })
  test('settings explain push needs the Home Screen first', async ({ page }) => {
    await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/settings' })
    await page.goto('/settings#notifications')
    await expect(page.getByTestId('ios-push-hint')).toContainText('Add to Home Screen')
    await expect(page.getByRole('button', { name: /Turn on push/ })).toHaveCount(0)
  })
})

test('the email preference centre: one-step unsubscribe from the link, signed out', async ({
  page,
}) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/settings' })
  const id = await viewerId(page)
  expect(id).not.toBe('')
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await expect(page).toHaveURL(/\/home$/)

  await page.goto(`/email/preferences?token=mockemail.${id}.digest&unsubscribe=1`)
  await expect(page.getByRole('heading', { name: 'Unsubscribe?' })).toBeVisible()
  await expect(page.getByText(/a•••@example.com/)).toBeVisible()
  await page.getByRole('button', { name: 'Unsubscribe' }).click()
  await expect(page.getByText(/You’re unsubscribed from all Afterglow emails/)).toBeVisible()
  for (const box of await page.getByRole('checkbox').all()) await expect(box).not.toBeChecked()
  await page.getByRole('checkbox', { name: /Watch party invites/ }).check()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.goto('/email/preferences?token=forged')
  await expect(page.getByText('This link isn’t valid.')).toBeVisible()
})

test('“This wasn’t me” acts on the button, not on opening the link', async ({ page }) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/home' })
  const id = await viewerId(page)
  await page.goto(`/account/not-me?token=mocknotme.${id}`)
  await expect(page.getByRole('heading', { name: 'This wasn’t me' })).toBeVisible()
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()

  await page.goto(`/account/not-me?token=mocknotme.${id}`)
  await page.getByRole('button', { name: 'Sign me out everywhere' }).click()
  await expect(page.getByRole('heading', { name: 'You’re signed out everywhere' })).toBeVisible()
  await page.goto('/settings')
  await expect(page.getByText('You’re browsing as a guest')).toBeVisible()
})
