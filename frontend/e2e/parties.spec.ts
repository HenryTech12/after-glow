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
  await expect(invites.getByRole('article')).toHaveCount(3)
  const requests = invites.getByRole('region', { name: 'Party requests' })
  await expect(requests.getByRole('article')).toHaveCount(1)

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
  // Invite more by email: the answer never says whether the address has an account.
  await page.getByRole('button', { name: 'Invite more' }).first().click()
  const more = page.getByRole('form', { name: 'Invite more' })
  await more.getByLabel('Invite by email').fill('not-an-email')
  await more.getByRole('button', { name: 'Send invites' }).click()
  await expect(more.getByRole('alert')).toContainText('Check the email addresses')
  await more.getByLabel('Invite by email').fill('nobody@example.com')
  await more.getByRole('button', { name: 'Send invites' }).click()
  await expect(more.getByRole('status')).toHaveText('Invites sent.')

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
  // The host keeps the playback controls, and can hand hosting over.
  await expect(page.getByRole('button', { name: 'Remove' })).toBeVisible()
  await page.getByRole('button', { name: 'Make host' }).click()
  await expect(page.getByRole('button', { name: 'Make host' })).toHaveCount(0)
  await expect(page.getByText('Gbenga controls playback')).toBeVisible()
  // Leaving as a member is just leaving: the party carries on with its new host.
  await expect(page.getByRole('button', { name: 'Leave party' })).toBeVisible()
})

test("chat: report, block and delete, with the room's filters", async ({ page }) => {
  await signUp(page, { email: 'mod@example.com', name: 'Mo', next: '/parties?tab=live' })
  await page
    .getByRole('article', { name: /Danfo Diaries with Tunde/ })
    .getByRole('link', { name: 'Join' })
    .click()
  const chat = page.getByRole('region', { name: 'Party chat' })
  await expect(chat.getByText('Made it! Snacks ready.')).toBeVisible()

  await page.getByLabel('Message').fill('Only an idiot skips the intro')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(chat.getByRole('alert')).toBeVisible()
  await expect(chat.getByText('Only an idiot skips the intro')).toHaveCount(0)

  await page.getByLabel('Message').fill('Popcorn time')
  await page.getByRole('button', { name: 'Send' }).click()
  const mine = chat.getByRole('listitem').filter({ hasText: 'Popcorn time' })
  await mine.getByRole('button', { name: /^More options/ }).click()
  await mine.getByRole('menuitem', { name: 'Delete' }).click()
  await expect(chat.getByText('Popcorn time')).toHaveCount(0)

  const kofi = chat.getByRole('listitem').filter({ hasText: 'Kofi' }).first()
  await kofi.getByRole('button', { name: 'More options: Kofi' }).click()
  await kofi.getByRole('menuitem', { name: 'Report' }).click()
  await kofi.getByRole('menuitem', { name: 'Spam' }).click()
  await expect(chat.getByRole('alert')).toHaveText('Thanks. The report was sent.')

  await kofi.getByRole('button', { name: 'More options: Kofi' }).click()
  await kofi.getByRole('menuitem', { name: 'Block Kofi' }).click()
  await expect(chat.getByRole('listitem').filter({ hasText: /^Kofi/ })).toHaveCount(0)
})

test('the host locks the room, mutes everyone and removes someone from the call', async ({
  page,
}) => {
  await signUp(page, { email: 'host2@example.com', name: 'Hadiza', next: '/parties' })
  await page.getByRole('button', { name: 'Start a party' }).click()
  const dialog = page.getByRole('dialog', { name: 'Start a party' })
  await dialog.getByLabel('What are you watching?').fill('okada')
  await dialog.getByRole('button', { name: 'Okada Kings' }).click()
  await dialog.getByRole('button', { name: 'Start the party' }).click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
  await page.goto('/parties?tab=hosting')
  const code = (await page.getByTestId('party-code').first().textContent())?.trim() ?? ''

  // A second account joins with the code (the mock keeps one database per browser).
  await signOut(page)
  await signUp(page, { email: 'friend2@example.com', name: 'Femi', next: '/parties' })
  const join = page.getByRole('form', { name: 'Join with code' })
  await join.getByLabel('Join with code').fill(code)
  await join.getByRole('button', { name: 'Join' }).click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
  await signIn(page, 'host2@example.com', '/parties?tab=hosting')
  await page.getByRole('link', { name: 'Open the room' }).first().click()
  await page.getByRole('button', { name: 'Join call' }).click()
  const controls = page.getByRole('toolbar', { name: 'Call controls' })
  await controls.getByRole('button', { name: 'Lock room' }).click()
  await expect(controls.getByRole('button', { name: 'Unlock room' })).toBeVisible()
  await controls.getByRole('button', { name: 'Mute all' }).click()
  await expect(page.getByText('Everyone else is muted.', { exact: false })).toBeVisible()

  const tiles = page.getByRole('list', { name: 'People in the call' })
  const femi = tiles.getByRole('listitem', { name: /^Femi/ })
  await expect(femi).toHaveAccessibleName(/mic off/)

  await femi.hover()
  await femi.getByRole('button', { name: 'Remove Femi from the party' }).click()
  await expect(tiles.getByRole('listitem', { name: /^Femi/ })).toHaveCount(0)
  await page.getByRole('tab', { name: /People/ }).click()
  await expect(page.getByRole('list', { name: 'People in the party' })).not.toContainText('Femi')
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

test('Party requests: accept one, and turn them off in Settings', async ({ page }) => {
  await signUp(page, { email: 'req@example.com', name: 'Rae', next: '/parties' })
  const requests = page.getByRole('region', { name: 'Party requests' })
  const luca = requests.getByRole('article', { name: /Seoul Night Shift with Luca/ })
  await expect(luca.getByRole('button', { name: 'Ignore' })).toBeVisible()
  await expect(luca.getByRole('button', { name: 'Remind me' })).toHaveCount(0)
  await luca.getByRole('button', { name: 'Accept' }).click()
  await expect(requests).toHaveCount(0)
  await page.getByRole('tab', { name: 'Upcoming' }).click()
  await expect(page.getByRole('article', { name: /Seoul Night Shift with Luca/ })).toBeVisible()

  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: 'Party requests' })
  await expect(toggle).toBeChecked()
  await page.getByLabel('Nobody').check()
  await expect(toggle).toHaveCount(0)
})

test('ignoring a Party request is quiet, and a turned-off setting hides the rest', async ({
  page,
}) => {
  await signUp(page, { email: 'ign@example.com', name: 'Ife', next: '/settings' })
  await page.getByRole('switch', { name: 'Party requests' }).click()
  await expect(page.locator('#privacy').getByText('Saved')).toBeVisible()
  await page.goto('/parties')
  await expect(page.getByRole('article', { name: /Owambe Season with Amaka/ })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Party requests' })).toHaveCount(0)
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'Party requests' }).click()
  await expect(page.locator('#privacy').getByText('Saved')).toBeVisible()
  await page.goto('/parties')
  const requests = page.getByRole('region', { name: 'Party requests' })
  await requests.getByRole('button', { name: 'Ignore' }).click()
  await expect(requests).toHaveCount(0)
})

test('a reported party message reaches the Studio moderation queue', async ({ page }) => {
  await signUp(page, { email: 'repo@example.com', name: 'Rep', next: '/parties?tab=live' })
  await page
    .getByRole('article', { name: /Danfo Diaries with Tunde/ })
    .getByRole('link', { name: 'Join' })
    .click()
  const chat = page.getByRole('region', { name: 'Party chat' })
  const kofi = chat.getByRole('listitem').filter({ hasText: 'Made it! Snacks ready.' })
  await kofi.getByRole('button', { name: 'More options: Kofi' }).click()
  await kofi.getByRole('menuitem', { name: 'Report' }).click()
  await kofi.getByRole('menuitem', { name: 'Abuse or harassment' }).click()
  await expect(chat.getByRole('alert')).toHaveText('Thanks. The report was sent.')

  await page.goto('/studio')
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  // The preview role lives in this page's memory, so move with Studio's own links.
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Moderation' })
    .click()
  const queue = page.getByRole('region', { name: 'Party chat' })
  const item = queue.getByRole('listitem').filter({ hasText: 'Made it! Snacks ready.' })
  await expect(item).toContainText('Danfo Diaries')
  await expect(item).toContainText('abuse ×1')
  await item.getByRole('button', { name: 'Hide' }).click()
  await expect(queue.getByText('Hidden from the party chat.')).toBeVisible()
  await expect(item).toHaveCount(0)
  await queue.getByLabel('Show party chat').selectOption('hidden')
  await expect(item).toBeVisible()
  await item.getByRole('button', { name: 'Pause posting 1 day' }).click()
  await expect(queue.getByText(/Kofi can’t post until/)).toBeVisible()
})
