import { expect, test, type Page } from '@playwright/test'

import { LIVE, createTestUser, signInLive } from './live-helpers'

// Movie Circles on the real API and its WebSocket gateway (Increment 9, D-077): a public comment
// from one viewer arrives live in another viewer's open circle, with no reload; the second
// viewer reports it and blocks its author, whose comments then disappear; Settings lists the
// block and unblocking brings the comment back.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

const TITLE = '/title/okada-kings'

/** The title page loads its circle as it nears the viewport: scroll to it, then open it. */
async function openCircle(page: Page) {
  const open = page.getByRole('button', { name: 'Open the circle' })
  await expect(async () => {
    await page.mouse.wheel(0, 1200)
    await expect(open).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 20_000 })
  await open.click()
  return page.getByRole('region', { name: 'Movie Circle' })
}

test('a comment arrives live; report, block and unblock', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const tag = Date.now().toString(36)
  const writerEmail = `circle-writer-${tag}@example.com`
  const readerEmail = `circle-reader-${tag}@example.com`
  createTestUser(writerEmail, { name: 'Kemi' })
  createTestUser(readerEmail, { name: 'Tunde' })

  const writerCtx = await browser.newContext()
  const readerCtx = await browser.newContext()
  const writer = await writerCtx.newPage()
  const reader = await readerCtx.newPage()

  // The writer posts publicly, so other viewers see the name.
  await signInLive(writer, writerEmail, '/settings')
  await writer
    .getByRole('group', { name: 'How you appear in Movie Circles' })
    .getByText('Public', { exact: true })
    .click()
  await expect(writer.getByText('Saved').first()).toBeVisible()

  // The reader opens the circle first and keeps it open: the comment must come over the socket.
  await signInLive(reader, readerEmail, TITLE)
  const socket = reader.waitForEvent('websocket', (ws) => ws.url().includes('/api/v1/ws'))
  const readerCircle = await openCircle(reader)
  await expect(readerCircle.getByRole('textbox', { name: 'Comment' })).toBeVisible()
  await socket

  await writer.goto(TITLE)
  const writerCircle = await openCircle(writer)
  const text = `opening scene sets the mood ${tag.replace(/\d/g, '')}`
  await writerCircle.getByLabel('Comment', { exact: true }).fill(text)
  await writerCircle.getByRole('button', { name: 'Post' }).click()
  await expect(writerCircle.getByText(text)).toBeVisible()

  const live = readerCircle.getByRole('listitem').filter({ hasText: text })
  await expect(live).toBeVisible({ timeout: 10_000 })
  await expect(live.getByText('Kemi')).toBeVisible()

  await live.getByRole('button', { name: 'Report or block' }).click()
  await live.getByRole('button', { name: 'Spam' }).click()
  await expect(readerCircle.getByText('Thanks. A moderator will look at it.')).toBeVisible()

  await live.getByRole('button', { name: 'Report or block' }).click()
  await live.getByRole('button', { name: 'Block Kemi' }).click()
  await expect(readerCircle.getByText('Kemi is blocked. Unblock in Settings.')).toBeVisible()
  await expect(readerCircle.getByText(text)).toHaveCount(0)

  await reader.goto('/settings')
  await reader.getByRole('button', { name: 'People you blocked in Movie Circles' }).click()
  const blocked = reader.getByRole('list', { name: 'Blocked people' })
  await expect(blocked.getByText('Kemi')).toBeVisible()
  await blocked.getByRole('button', { name: 'Unblock' }).click()
  await expect(reader.getByText('You haven’t blocked anyone.')).toBeVisible()

  await reader.goto(TITLE)
  await expect((await openCircle(reader)).getByText(text)).toBeVisible()

  await writerCtx.close()
  await readerCtx.close()
})
