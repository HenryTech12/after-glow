import { expect, test, type Page } from './test'

import { LIVE, createTestUser, signInLive } from './live-helpers'

// The build as it is deployed (D-093, D-099): every request goes to the real API, features
// without a backend are left out (no link, no button, their pages answer 404), and no page asks
// the API for an endpoint it does not have.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

/** Every /api/v1 response this page receives that the API does not route (404 NOT_FOUND). */
function watchUnrouted(page: Page): string[] {
  const unrouted: string[] = []
  page.on('response', async (res) => {
    const url = new URL(res.url())
    if (!url.pathname.startsWith('/api/v1/') || res.status() !== 404) return
    const body = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string }
    } | null
    // The API's answer for a route it does not have; a missing comment or title has its own
    // code (COMMENT_NOT_FOUND, ...), which is a real answer, not a gap.
    if (body?.error?.code === 'NOT_FOUND' && body.error.message === 'Not Found') {
      unrouted.push(`${res.request().method()} ${url.pathname}`)
    }
  })
  return unrouted
}

test('a signed-in viewer meets no unbuilt feature and no missing endpoint', async ({
  page,
}, info) => {
  test.slow()
  const unrouted = watchUnrouted(page)
  const email = `deployed-${info.project.name}-${Date.now().toString(36)}@example.com`
  createTestUser(email, { name: 'Ada' })
  await signInLive(page, email, '/home')

  // Navigation: no Community, no Downloads; Watch Party stays one tap away on phones.
  const nav = page.getByRole('navigation').first()
  await expect(page.getByRole('link', { name: 'Community' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Downloads' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Watch Party' }).first()).toBeVisible()

  // A title page: no rating, reviews or Download; the rest is there.
  await page.goto('/title/okada-kings')
  await expect(page.getByRole('heading', { level: 1, name: 'Okada Kings' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Watch party', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0)
  await page.mouse.wheel(0, 4000)
  await expect(page.getByRole('heading', { name: /More like this/i })).toBeVisible()
  await expect(page.getByRole('heading', { name: /Reviews/i })).toHaveCount(0)
  await expect(page.getByText(/auto-translated on request/)).toHaveCount(0)

  // The other main pages.
  for (const path of ['/movies', '/search?q=okada', '/mylist', '/parties', '/glow', '/requests']) {
    await page.goto(path)
    await expect(page.locator('main')).toBeVisible()
  }
  await page.waitForLoadState('networkidle')
  expect(unrouted, 'requests to endpoints the API does not have').toEqual([])
})

test('the pages of unbuilt features answer 404', async ({ page }) => {
  for (const path of ['/community', '/groups/any', '/groups/join/any', '/clips/any', '/offline']) {
    const res = await page.goto(path)
    expect(res?.status(), path).toBe(404)
  }
})
