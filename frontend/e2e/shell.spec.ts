import { expect, test } from '@playwright/test'

test('signed-out visitors get the marketing home; “Browse without an account” opens the app', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Every film hits harder when you’re not alone.' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Browse without an account' }).first().click()
  await expect(page).toHaveURL(/\/home$/)
  await expect(page.getByRole('region', { name: 'Featured titles' })).toBeVisible()
})

test('home shows the shell with the right navigation for the viewport', async ({
  page,
  isMobile,
}) => {
  await page.goto('/home')
  await expect(page).toHaveTitle(/Home · Afterglow/)
  await expect(page.getByRole('link', { name: 'Afterglow home' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Search' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Downloads' })).toBeVisible()

  const primaryLinks = page.getByRole('navigation', { name: 'Primary' })
  if (isMobile) {
    const bottom = primaryLinks.filter({ hasText: 'Watchlist' })
    await expect(bottom).toBeVisible()
    await expect(bottom.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: 'Movies' })).toBeHidden()
  } else {
    const top = primaryLinks.filter({ hasText: 'Watch Party' })
    await expect(top).toBeVisible()
    await expect(top.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: 'Watchlist' })).toBeHidden()
  }
})

test('no horizontal overflow and touch targets are at least 44px', async ({ page }) => {
  await page.goto('/home')
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)

  const small = await page.evaluate(() =>
    [...document.querySelectorAll('header a, nav a')]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { name: el.textContent || el.getAttribute('aria-label'), w: r.width, h: r.height }
      })
      .filter((r) => r.w < 44 || r.h < 44),
  )
  expect(small).toEqual([])
})

test('skip link moves focus to the main content', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard navigation is a desktop concern')
  await page.goto('/home')
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#main$/)
})

test('unknown routes show the branded not-found page with a 404 status', async ({ page }) => {
  const response = await page.goto('/this-page-does-not-exist')
  expect(response?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'We couldn’t find that page' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page).toHaveURL(/\/home$/)
})

test('the offline fallback page is reachable (the service worker precaches it)', async ({
  page,
}) => {
  const res = await page.goto('/no-connection')
  expect(res?.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'You’re offline' })).toBeVisible()
})

test('manifest and icons are served for installation', async ({ request }) => {
  const manifest = await request.get('/manifest.webmanifest')
  expect(manifest.ok()).toBe(true)
  const body = await manifest.json()
  expect(body.name).toBe('Afterglow')
  for (const icon of body.icons as { src: string }[]) {
    expect((await request.get(icon.src)).ok(), icon.src).toBe(true)
  }
})

test('security headers are set and the service worker is never cached', async ({ request }) => {
  const page = await request.get('/home')
  expect(page.headers()['x-content-type-options']).toBe('nosniff')
  expect(page.headers()['x-frame-options']).toBe('DENY')
  expect(page.headers()['x-powered-by']).toBeUndefined()
  const sw = await request.get('/sw.js')
  expect(sw.headers()['cache-control']).toContain('no-store')
})
