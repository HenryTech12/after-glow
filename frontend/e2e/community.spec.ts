import { expect, type Page, test } from '@playwright/test'

import { signUp } from './helpers'

// Movie Circles, clips, ratings and community groups (spec 8.6, 8.8, 8.10, 8.12) on the mock API.

async function showControls(page: Page, isMobile: boolean) {
  if (isMobile) {
    if ((await page.getByTestId('player').getAttribute('data-chrome')) === 'hidden') {
      await page.getByTestId('player-surface').tap({ position: { x: 100, y: 200 } })
    }
  } else {
    await page.mouse.move(300, 300)
    await page.mouse.move(320, 310)
  }
}

test('a guest reads the circle up to the moment, but cannot post', async ({ page, isMobile }) => {
  await page.goto('/watch/okada-kings?t=20')
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return !!v && v.currentTime > 19
  })
  await showControls(page, isMobile)
  await page.getByRole('button', { name: /^Movie Circle/ }).click()
  const circle = page.getByRole('region', { name: 'Movie Circle' })
  await expect(circle.getByRole('list', { name: 'Comments' })).toBeVisible()
  await expect(circle.getByTestId('hidden-later')).toContainText('later stay hidden')
  await expect(circle.getByText('to comment and react')).toBeVisible()
  await expect(circle.getByRole('tab', { name: /After the credits/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('comment in the circle and make a clip from the player', async ({ page, isMobile }) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/watch/okada-kings?t=25' })
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return !!v && v.currentTime > 24
  })
  await showControls(page, isMobile)
  await page.getByRole('button', { name: /^Movie Circle/ }).click()
  const circle = page.getByRole('region', { name: 'Movie Circle' })
  await circle.getByLabel('Comment', { exact: true }).fill('mmm fantastic')
  await circle.getByRole('button', { name: 'Post' }).click()
  await expect(circle.getByText('Saved as a private note')).toBeVisible()
  await expect(circle.getByText('mmm fantastic')).toBeVisible()
  await expect(circle.getByText('Only you').first()).toBeVisible()
  await circle.getByRole('button', { name: 'Close Movie Circle' }).click()

  await showControls(page, isMobile)
  await page.getByRole('button', { name: 'Clip', exact: true }).click()
  const clip = page.getByRole('region', { name: 'Make a clip' })
  await clip.getByLabel('Caption (optional)').fill('That entrance')
  await clip.getByRole('button', { name: 'Make clip' }).click()
  await expect(clip.getByText('Your clip is ready')).toBeVisible()
  await clip.getByRole('link', { name: 'Open the clip page' }).click()
  await expect(page).toHaveURL(/\/clips\/clp_/)
  await expect(page.getByRole('heading', { name: 'That entrance' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Watch Okada Kings on/ })).toBeVisible()
})

test('rate and review a title', async ({ page }) => {
  await signUp(page, { email: 'rae@example.com', name: 'Rae', next: '/title/okada-kings' })
  // The rating loads as it nears the screen or is scrolled past (D-060).
  await page.getByRole('heading', { name: 'Availability' }).scrollIntoViewIfNeeded()
  await page.getByRole('radio', { name: '4 stars' }).click()
  await expect(page.getByText('Rating saved')).toBeVisible()
  await page.getByRole('button', { name: 'Write a review' }).click()
  await page.getByLabel('Your review').fill('A brilliant ride through Lagos traffic.')
  await page.getByRole('button', { name: 'Post review' }).click()
  await expect(page.getByText('Review posted')).toBeVisible()
  await expect(page.getByText('A brilliant ride through Lagos traffic.')).toBeVisible()
})

test('groups: post a poll, vote, debate by side, and start a group party', async ({ page }) => {
  await signUp(page, { email: 'gio@example.com', name: 'Gio', next: '/community' })
  await page.getByRole('link', { name: /Nollywood Night Owls/ }).click()
  await expect(page.getByRole('heading', { name: 'Nollywood Night Owls' })).toBeVisible()
  const chat = page.getByRole('list', { name: 'Group chat' })
  await expect(chat.getByText('What should we watch together this weekend?')).toBeVisible()
  await chat.getByRole('button', { name: /^Owambe Season/ }).click()
  await expect(chat.getByText(/4 votes/)).toBeVisible()

  await chat.getByRole('button', { name: /^Disagree/ }).click()
  await chat.getByRole('button', { name: /^Replies/ }).click()
  const disagree = chat.getByRole('region', { name: 'Disagree replies' })
  await disagree.getByLabel('Reply on the Disagree side').fill('Pace matters')
  await disagree.getByRole('button', { name: 'Reply' }).click()
  await expect(disagree.getByText('Pace matters')).toBeVisible()
  await expect(chat.getByRole('button', { name: 'Spoiler · Tap to reveal' })).toBeVisible()

  await page.getByRole('radio', { name: 'Poll' }).click()
  await page.getByLabel('Question').fill('Snacks?')
  await page.getByLabel('Option 1').fill('Chin chin')
  await page.getByLabel('Option 2').fill('Puff puff')
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(chat.getByText('Snacks?')).toBeVisible()

  await page.getByRole('button', { name: 'Watch party for the group' }).click()
  const dialog = page.getByRole('dialog', { name: 'Watch party for the group' })
  await dialog.getByLabel('What are you watching?').fill('okada')
  await dialog.getByRole('button', { name: 'Start Okada Kings' }).click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
})

test('create a private group and join it with the invite link from another account', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined)
  await signUp(page, { email: 'own@example.com', name: 'Ola', next: '/community' })
  await page.getByRole('button', { name: 'Create a group' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create a group' })
  await dialog.getByLabel('Group name').fill('Secret Screenings')
  await dialog.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('heading', { name: 'Secret Screenings' })).toBeVisible()
  const groupUrl = page.url()
  const invitePath = await page.evaluate(async (id) => {
    const res = await fetch(`/api/v1/groups/${id}`)
    return res.ok ? ((await res.json()) as { invite_path: string }).invite_path : null
  }, groupUrl.split('/').pop())
  const invite =
    invitePath ??
    (await page.evaluate(() => {
      const raw = localStorage.getItem('afterglow:mock-community:v1')!
      const db = JSON.parse(raw) as { groups: { id: string; invite_token: string }[] }
      const g = db.groups.at(-1)!
      return `/groups/join/${g.id}.${g.invite_token}`
    }))

  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await signUp(page, { email: 'friend@example.com', name: 'Femi', next: '/home' })
  await page.goto(groupUrl)
  await expect(page.getByRole('heading', { name: 'This group isn’t here' })).toBeVisible()
  await page.goto(invite)
  await page.getByRole('button', { name: 'Join group' }).click()
  await expect(page.getByRole('heading', { name: 'Secret Screenings' })).toBeVisible()
})
