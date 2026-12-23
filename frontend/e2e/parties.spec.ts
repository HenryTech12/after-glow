import { expect, test } from '@playwright/test'

import { signIn, signOut, signUp } from './helpers'

// Watch parties and notifications (spec 8.9, 8.14) on the mock API.

test('guests see the way in, never a party', async ({ page }) => {
  await page.goto('/parties')
  await expect(page.getByRole('heading', { name: 'Watch together with an account' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start a party' })).toHaveCount(0)
  await page.goto('/parties/pty_doesnotexist')
  await expect(page.getByRole('heading', { name: 'Sign in to join the party' })).toBeVisible()
})

test('accept an invite from the bell, join the live party and chat', async ({ page, isMobile }) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/parties' })
  const invites = page.getByRole('tabpanel')
  await expect(invites.getByRole('article', { name: /Owambe Season with Amaka/ })).toBeVisible()
  await expect(invites.getByRole('article')).toHaveCount(2)

  if (!isMobile) {
    await page.getByRole('link', { name: /Notifications, \d+ unread/ }).click()
    const panel = page.getByRole('dialog', { name: 'Notifications' })
    await expect(panel.getByText('Amaka invited you to a watch party')).toBeVisible()
    await page.keyboard.press('Escape')
  }

  await page.getByRole('tab', { name: 'Live now' }).click()
  const live = page.getByRole('article', { name: /Danfo Diaries with Tunde/ })
  await live.getByRole('link', { name: 'Join' }).click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
  await expect(page.getByText('Tunde controls playback')).toBeVisible()
  const chat = page.getByRole('region', { name: 'Party chat' })
  await expect(chat.getByText('Made it! Snacks ready.')).toBeVisible()
  await page.getByLabel('Message').fill('Hello from Ada @Tun')
  await page.getByRole('button', { name: '@Tunde' }).click()
  await expect(page.getByLabel('Message')).toHaveValue('Hello from Ada @Tunde ')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(chat.getByText(/Hello from Ada/)).toBeVisible()
  // Members follow the host: no play or seek buttons of their own.
  await expect(page.getByRole('button', { name: 'Back 10 seconds' })).toHaveCount(0)
  await page.getByRole('button', { name: 'React 🔥' }).click()
})

test('host a party, then join it from another account with the code', async ({ page }) => {
  await signUp(page, { email: 'host@example.com', name: 'Hana', next: '/parties' })
  await page.getByRole('button', { name: 'Start a party' }).click()
  const dialog = page.getByRole('dialog', { name: 'Start a party' })
  await dialog.getByLabel('What are you watching?').fill('okada')
  await dialog.getByRole('button', { name: 'Okada Kings' }).click()
  await dialog.getByText('Schedule', { exact: true }).click()
  await dialog.getByRole('button', { name: 'Schedule the party' }).click()
  await expect(page.getByRole('tab', { name: 'Hosting' })).toHaveAttribute('aria-selected', 'true')
  const code = (await page.getByTestId('party-code').first().textContent())?.trim() ?? ''
  expect(code).toMatch(/^GLOW-[A-Z2-9]{4}-[A-Z2-9]{4}$/)

  await signOut(page)
  await signUp(page, { email: 'guest@example.com', name: 'Gbenga', next: '/parties' })
  const join = page.getByRole('form', { name: 'Join with code' })
  await join.getByLabel('Join with code').fill('GLOW-AAAA-AAAA')
  await join.getByRole('button', { name: 'Join' }).click()
  await expect(join.getByRole('alert')).toHaveText('Code not valid or expired.')
  await join.getByLabel('Join with code').fill(code.toLowerCase())
  await join.getByRole('button', { name: 'Join' }).click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
  await expect(page.getByText(/You’re in\. The room opens at the start time/)).toBeVisible()

  await signIn(page, 'host@example.com', '/parties?tab=upcoming')
  await expect(page.getByRole('article', { name: /Okada Kings/ })).toBeVisible()
  await page
    .getByRole('article', { name: /Okada Kings/ })
    .getByRole('link', { name: 'Details' })
    .click()
  await page.getByRole('button', { name: 'Start now' }).click()
  await expect(page.getByRole('region', { name: 'Party chat' })).toBeVisible()
  await page.getByRole('tab', { name: /People/ }).click()
  await expect(page.getByRole('list', { name: 'People in the party' })).toContainText('Gbenga')
  // The host keeps the playback controls.
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible()
})

test('a code link signs you in and comes back with the code filled in', async ({ page }) => {
  await page.goto('/parties?code=GLOW-ABCD-EFGH')
  await page.getByRole('link', { name: 'Create free account' }).click()
  await expect(page).toHaveURL(/next=%2Fparties%3Fcode%3DGLOW-ABCD-EFGH/)
})

test('the notification centre lists invites and accepts them', async ({ page }) => {
  await signUp(page, { email: 'nia@example.com', name: 'Nia', next: '/notifications' })
  const invite = page
    .getByRole('listitem')
    .filter({ hasText: 'Ji-woo invited you to a watch party' })
  await invite.getByRole('button', { name: 'Accept invite' }).click()
  await expect(invite.getByRole('button', { name: 'Accept invite' })).toHaveCount(0)
  await page.goto('/parties?tab=upcoming')
  await expect(page.getByRole('article', { name: /Rain on Euljiro/ })).toBeVisible()
})
