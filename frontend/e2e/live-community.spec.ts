import { expect, type Page, test } from './test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Community on the real API and its WebSocket gateway (Increment 11, D-135 to D-140): a private
// group joined by its invite link, posts that reach the other member as they are written and
// leave when deleted, a report that a moderator settles in Studio, and a rating with a review.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

/** The owner's invite link, as Copy invite link would give it. */
async function invitePath(page: Page): Promise<string> {
  const id = new URL(page.url()).pathname.split('/').pop()!
  const path = await page.evaluate(
    async ([api, gid]) => {
      const res = await fetch(`${api}/api/v1/groups/${gid}`, { credentials: 'include' })
      return ((await res.json()) as { invite_path: string | null }).invite_path
    },
    [LIVE!, id] as const,
  )
  expect(path).toMatch(/^\/groups\/join\/grp_/)
  return path!
}

/** Posts a message, trying again while slow mode (2 s per person, D-136) holds it back. */
async function send(page: Page, text: string) {
  const box = page.getByLabel('Message', { exact: true })
  await box.fill(text)
  await expect(async () => {
    if ((await box.inputValue()) === text) {
      await page.getByRole('button', { name: 'Post', exact: true }).click()
    }
    await expect(page.getByRole('list', { name: 'Group chat' }).getByText(text)).toBeVisible({
      timeout: 1000,
    })
  }).toPass({ timeout: 15_000 })
}

test('a private group: invite, live posts and removals, a report settled in Studio', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.setTimeout(180_000)
  const tag = Date.now().toString(36)
  const ownerEmail = `group-owner-${tag}@example.com`
  const memberEmail = `group-member-${tag}@example.com`
  const modEmail = `group-mod-${tag}@example.com`
  const secret = newTotpSecret()
  createTestUser(ownerEmail, { name: 'Ola' })
  createTestUser(memberEmail, { name: 'Femi' })
  createTestUser(modEmail, { name: 'Mo', roles: ['moderator'], totpSecret: secret })

  const owner = await (await browser.newContext()).newPage()
  const member = await (await browser.newContext()).newPage()

  await signInLive(owner, ownerEmail, '/community')
  await owner.getByRole('button', { name: 'Create a group' }).first().click()
  const dialog = owner.getByRole('dialog', { name: 'Create a group' })
  await dialog.getByLabel('Group name').fill(`Screenings ${tag}`)
  await dialog.getByRole('button', { name: 'Create group' }).click()
  await expect(owner.getByRole('heading', { name: `Screenings ${tag}` })).toBeVisible()
  const groupUrl = new URL(owner.url()).pathname
  const invite = await invitePath(owner)

  // A private group is not there for someone without the link; with it, one tap joins.
  await signInLive(member, memberEmail, groupUrl)
  await expect(member.getByRole('heading', { name: 'This group isn’t here' })).toBeVisible()
  await member.goto(invite)
  await member.getByRole('button', { name: 'Join group' }).click()
  await expect(member.getByRole('heading', { name: `Screenings ${tag}` })).toBeVisible()

  // The owner's chat is open: the member's message arrives without a reload.
  await owner.reload()
  const ownerChat = owner.getByRole('list', { name: 'Group chat' })
  await expect(owner.getByText('Nothing here yet. Start the conversation.')).toBeVisible()
  await send(member, `Hello from Femi ${tag}`)
  await expect(ownerChat.getByText(`Hello from Femi ${tag}`)).toBeVisible()

  // A movie card from the owner reaches the member (a "changed" event: the posts reload).
  const memberChat = member.getByRole('list', { name: 'Group chat' })
  await owner.getByRole('radio', { name: 'Movie card' }).click()
  await owner.getByLabel('Which title?').fill('okada')
  await owner.getByRole('button', { name: 'Share Okada Kings' }).click()
  await owner.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(memberChat.getByRole('link', { name: 'Okada Kings' }).first()).toBeVisible()
  // Clips in groups wait for the clips increment: no Clip option on the real API.
  await expect(owner.getByRole('radio', { name: 'Clip' })).toHaveCount(0)

  // A message the owner deletes leaves the member's screen too.
  await owner.getByRole('radio', { name: 'Message' }).click()
  await send(owner, `Wrong group ${tag}`)
  await expect(memberChat.getByText(`Wrong group ${tag}`)).toBeVisible()
  await ownerChat
    .getByRole('listitem', { name: 'Post by you' })
    .filter({ hasText: `Wrong group ${tag}` })
    .getByRole('button', { name: 'Delete' })
    .click()
  await expect(memberChat.getByText(`Wrong group ${tag}`)).toHaveCount(0)

  // The owner reports the member's message; a moderator removes it in Studio.
  await ownerChat
    .getByRole('listitem', { name: 'Post by Femi' })
    .getByRole('button', { name: 'Report' })
    .click()
  await owner
    .getByRole('group', { name: 'Report reason' })
    .getByRole('button', { name: 'Spam' })
    .click()
  await expect(owner.getByText('Thanks. Our moderators will take a look.')).toBeVisible()

  const studio = await (await browser.newContext()).newPage()
  await signInStudio(studio, modEmail, secret)
  await studio.goto('/studio/moderation')
  const reports = studio.getByRole('list', { name: 'Reports' })
  const report = reports.getByRole('listitem').filter({ hasText: `Hello from Femi ${tag}` })
  await expect(report).toBeVisible()
  // The queue never names the person who reported.
  await expect(report).not.toContainText('Ola')
  await report.getByRole('button', { name: 'Remove content' }).click()
  await expect(report).not.toBeVisible()

  await member.reload()
  await expect(member.getByRole('heading', { name: `Screenings ${tag}` })).toBeVisible()
  await expect(member.getByText(`Hello from Femi ${tag}`)).toHaveCount(0)
})

test('rate a title and review it; the review shows to a guest', async ({ page, browser }, info) => {
  const tag = `${info.project.name}-${Date.now().toString(36)}`
  const email = `rater-${tag}@example.com`
  createTestUser(email, { name: 'Rae' })
  await signInLive(page, email, '/title/okada-kings')
  await page.getByRole('heading', { name: 'Availability' }).scrollIntoViewIfNeeded()
  await page.getByRole('radio', { name: '4 stars' }).click()
  await expect(page.getByText('Rating saved')).toBeVisible()
  const text = `A brilliant ride through Lagos traffic (${tag}).`
  await page.getByRole('button', { name: 'Write a review' }).click()
  await page.getByLabel('Your review').fill(text)
  await page.getByRole('button', { name: 'Post review' }).click()
  await expect(page.getByText('Review posted')).toBeVisible()

  const guest = await (await browser.newContext()).newPage()
  await guest.goto('/title/okada-kings')
  await guest.getByRole('heading', { name: 'Availability' }).scrollIntoViewIfNeeded()
  await expect(guest.getByText(text)).toBeVisible()
  await expect(guest.getByText(/found this helpful/)).toHaveCount(0)
})
