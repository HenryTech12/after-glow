import { execFileSync } from 'node:child_process'

import { expect, type Page, test } from './test'

import {
  LIVE,
  createTestUser,
  linkFromEmail,
  newTotpSecret,
  signInLive,
  signInStudio,
} from './live-helpers'

// Notifications, email and push on the real API (Increment 12, D-142 to D-146): a sign-in from a
// new browser emails "This wasn't me", whose button signs the account out everywhere; group
// posts arrive as one counted notice that "Mark all as read" clears; an email's preference link
// unsubscribes signed out; push settings ask the browser nothing before a click; the Studio shows
// today's email against the daily cap.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

const BACKEND = process.env.E2E_BACKEND_DIR ?? '../backend'

/** The preference-centre link an email's footer carries, made by the server's own signer. */
function preferencesPath(userId: string, scope: string): string {
  const script = [
    'import sys, uuid',
    'from app.core.config import get_settings',
    'from app.modules.email import links',
    'print(links.preferences_url(get_settings(), uuid.UUID(sys.argv[1]), sys.argv[2]))',
  ].join('\n')
  const out = execFileSync('.venv/bin/python', ['-c', script, userId, scope], {
    cwd: BACKEND,
    stdio: 'pipe',
  })
  const url = new URL(String(out).trim())
  return url.pathname + url.search
}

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

test('a new browser’s sign-in emails “This wasn’t me”, which signs out everywhere', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.setTimeout(120_000)
  const email = `new-device-${Date.now().toString(36)}@example.com`
  createTestUser(email, { name: 'Tolu' })

  // The first browser is the account's first: nothing to warn about.
  const first = await (await browser.newContext()).newPage()
  await signInLive(first, email, '/settings')
  await expect(first.getByRole('heading', { name: 'Notifications' })).toBeVisible()

  const second = await (await browser.newContext()).newPage()
  await signInLive(second, email, '/home')
  const notMe = await linkFromEmail(email, /New sign-in to your/)
  expect(notMe).toMatch(/^\/account\/not-me\?token=/)

  // Opening the link does nothing by itself (mail scanners open links).
  await second.goto(notMe)
  await expect(second.getByRole('heading', { name: 'This wasn’t me' })).toBeVisible()
  await first.reload()
  await expect(first.getByRole('heading', { name: 'Notifications' })).toBeVisible()

  await second.getByRole('button', { name: 'Sign me out everywhere' }).click()
  await expect(second.getByRole('heading', { name: 'You’re signed out everywhere' })).toBeVisible()
  await expect(second.getByText(/emailed you a link to choose a new password/)).toBeVisible()
  await linkFromEmail(email, /Reset your/)
  await first.reload()
  await expect(first.getByText('You’re browsing as a guest')).toBeVisible()
})

test('group posts arrive as one counted notice; “Mark all as read” clears it', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.setTimeout(120_000)
  const tag = Date.now().toString(36)
  const ownerEmail = `notice-owner-${tag}@example.com`
  const memberEmail = `notice-member-${tag}@example.com`
  createTestUser(ownerEmail, { name: 'Ola' })
  createTestUser(memberEmail, { name: 'Femi' })

  const owner = await (await browser.newContext()).newPage()
  const member = await (await browser.newContext()).newPage()
  await signInLive(owner, ownerEmail, '/community')
  await owner.getByRole('button', { name: 'Create a group' }).first().click()
  const dialog = owner.getByRole('dialog', { name: 'Create a group' })
  await dialog.getByLabel('Group name').fill(`Notices ${tag}`)
  await dialog.getByRole('button', { name: 'Create group' }).click()
  await expect(owner.getByRole('heading', { name: `Notices ${tag}` })).toBeVisible()
  const invite = await invitePath(owner)

  await signInLive(member, memberEmail, invite)
  await member.getByRole('button', { name: 'Join group' }).click()
  await expect(member.getByRole('heading', { name: `Notices ${tag}` })).toBeVisible()
  await member.goto('/home')

  const box = owner.getByLabel('Message', { exact: true })
  for (const text of [`First ${tag}`, `Second ${tag}`]) {
    await box.fill(text)
    await expect(async () => {
      if ((await box.inputValue()) === text) {
        await owner.getByRole('button', { name: 'Post', exact: true }).click()
      }
      await expect(owner.getByRole('list', { name: 'Group chat' }).getByText(text)).toBeVisible({
        timeout: 1000,
      })
    }).toPass({ timeout: 15_000 })
  }

  await member.goto('/notifications')
  await expect(member.getByText(`2 new posts in Notices ${tag}`)).toBeVisible()
  await expect(member.getByText(`Ola: Second ${tag}`)).toBeVisible()
  await expect(member.getByText('1 unread')).toBeVisible()
  // Opening the centre read nothing.
  await member.reload()
  await expect(member.getByText('1 unread')).toBeVisible()
  await member.getByRole('button', { name: 'Mark all as read' }).click()
  await expect(member.getByText('All read')).toBeVisible()
  await member.reload()
  await expect(member.getByText('All read')).toBeVisible()
})

test('an email’s preference link unsubscribes signed out, and settings show it', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `prefs-${Date.now().toString(36)}@example.com`
  const userId = createTestUser(email, { name: 'Ngozi' })

  await page.goto(`${preferencesPath(userId, 'party_invites')}&unsubscribe=1`)
  await expect(page.getByRole('heading', { name: 'Unsubscribe?' })).toBeVisible()
  await expect(page.getByText(/“Watch party invites” emails/)).toBeVisible()
  await page.getByRole('button', { name: 'Unsubscribe' }).click()
  await expect(
    page.getByText(/You’re unsubscribed from “Watch party invites” emails/),
  ).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /Watch party invites/ })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: /Films you asked for/ })).toBeChecked()

  await page.goto('/email/preferences?token=forged')
  await expect(page.getByText('This link isn’t valid.')).toBeVisible()

  await signInLive(page, email, '/settings')
  await expect(
    page.getByRole('checkbox', { name: 'Watch party invites: Email', exact: true }),
  ).not.toBeChecked()
  await expect(
    page.getByRole('checkbox', { name: 'Watch party invites: Push', exact: true }),
  ).toBeChecked()
  // Push asks the browser nothing until the person presses a button.
  await expect(page.getByTestId('push-settings')).toBeVisible()
  expect(await page.evaluate(() => Notification.permission)).not.toBe('granted')
})

test('Studio shows today’s email against the daily cap to admins', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `email-admin-${Date.now().toString(36)}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Ade', roles: ['admin'], totpSecret: secret })
  await signInStudio(page, email, secret)
  await page.goto('/studio/health')
  await expect(page.getByRole('heading', { name: 'Email today' })).toBeVisible()
  await expect(page.getByRole('meter', { name: 'Emails sent today' })).toBeVisible()
  await expect(page.getByText(/of 300 sent/)).toBeVisible()
})
