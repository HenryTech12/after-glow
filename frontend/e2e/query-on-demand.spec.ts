import { expect, type Page, test } from '@playwright/test'

// TanStack Query loads on demand (D-057): browse and search render the server's data and fetch
// TanStack Query only for a filter change, the next page or a retry; My list never needs it.

// A string only TanStack Query's shipped code contains.
const TANSTACK = 'No QueryClient set'

/** Whether any script the page has loaded so far contains TanStack Query. */
async function tanstackLoaded(page: Page): Promise<boolean> {
  return page.evaluate(async (needle) => {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => u.includes('/_next/static/chunks/') && u.endsWith('.js'))
    for (const url of urls) {
      const text = await fetch(url).then((r) => r.text())
      if (text.includes(needle)) return true
    }
    return false
  }, TANSTACK)
}

async function settled(page: Page) {
  await page.waitForFunction(() => document.readyState === 'complete')
  await page.waitForTimeout(1500)
}

test('a browse filter change is rendered by the server, without TanStack Query', async ({
  page,
}) => {
  await page.goto('/series')
  await settled(page)
  const grid = page.getByTestId('browse-grid')
  const all = await grid.getByRole('listitem').count()
  expect(all).toBeGreaterThan(0)
  expect(await tanstackLoaded(page)).toBe(false)

  await page.getByLabel('Country or region').selectOption('NG')
  await expect(page).toHaveURL(/country=NG/)
  await expect.poll(() => grid.getByRole('listitem').count()).toBeLessThan(all)
  await expect(grid.locator('a[href="/title/eko-nights"]').first()).toBeVisible()
  await expect(grid).toHaveAttribute('aria-busy', 'false')
  expect(await tanstackLoaded(page)).toBe(false)
})

test('the next page waits until the viewer scrolls (D-068)', async ({ page }) => {
  await page.goto('/movies')
  await settled(page)
  const cards = page.getByTestId('browse-grid').getByRole('listitem')
  // Loaded and idle, nothing touched: the server's first page only, no TanStack Query.
  expect(await cards.count()).toBe(18)
  expect(await tanstackLoaded(page)).toBe(false)
  // Scrolling is what loads it. The status line under the grid changes text as the page loads,
  // so scroll by wheel rather than to that line.
  await expect(async () => {
    await page.mouse.wheel(0, 600)
    expect(await cards.count()).toBeGreaterThan(18)
  }).toPass()
})

test('the next page loads TanStack Query, and no card repeats', async ({ page }) => {
  await page.goto('/movies', { waitUntil: 'commit' })
  const cards = page.getByTestId('browse-grid').getByRole('listitem')
  await expect.poll(() => cards.count()).toBeGreaterThan(0)
  // Scroll until the list ends (the status line's text changes on the way).
  await expect(async () => {
    await page.mouse.wheel(0, 1200)
    await expect(page.getByText('That’s everything.')).toBeVisible({ timeout: 500 })
  }).toPass()
  expect(await cards.count()).toBeGreaterThan(18)
  const hrefs = await cards
    .locator('a[href^="/title/"]')
    .evaluateAll((as) => as.map((a) => a.getAttribute('href')))
  expect(new Set(hrefs).size).toBe(hrefs.length)
  expect(await tanstackLoaded(page)).toBe(true)
})

test('if TanStack Query cannot load, the next page shows Retry, which loads it', async ({
  page,
}) => {
  // Every chunk with TanStack Query in it is refused (route prefetches carry it too) until the
  // error shows, as when the network drops.
  let offline = true
  let refused = 0
  await page.route('**/_next/static/chunks/*.js', async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    if (offline && body.includes(TANSTACK)) {
      refused += 1
      return route.abort()
    }
    return route.fulfill({ response, body })
  })
  await page.goto('/movies')
  const cards = page.getByTestId('browse-grid').getByRole('listitem')
  // Scrolling asks for the next page by itself; the refused module fails it.
  const failed = page.getByRole('heading', { name: 'More titles didn’t load' })
  await expect(async () => {
    await page.mouse.wheel(0, 1200)
    await expect(failed).toBeVisible({ timeout: 500 })
  }).toPass()
  expect(await cards.count()).toBe(18)
  offline = false
  // Pressed from the keyboard: on the emulated phone the page is still scrolling under a tap.
  await page.getByRole('button', { name: 'Retry' }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => cards.count()).toBeGreaterThan(18)
  await expect(page.getByRole('heading', { name: 'More titles didn’t load' })).toHaveCount(0)
  expect(refused).toBeGreaterThan(0)
})

test('a search link renders its results without TanStack Query; typing loads it', async ({
  page,
}) => {
  await page.goto('/search?q=harmattan')
  await settled(page)
  const titles = page.getByRole('region', { name: 'Titles' })
  await expect(titles.locator('a[href="/title/harmattan-letters"]').first()).toBeVisible()
  expect(await tanstackLoaded(page)).toBe(false)

  await page.getByRole('combobox', { name: /Search titles/ }).fill('okada')
  await expect(page).toHaveURL(/q=okada/)
  await expect(titles.locator('a[href="/title/okada-kings"]').first()).toBeVisible()
  expect(await tanstackLoaded(page)).toBe(true)
})

test('the empty search page shows popular searches from the server', async ({ page }) => {
  await page.goto('/search')
  await settled(page)
  await expect(page.getByRole('heading', { name: 'Popular searches' })).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Popular searches' }).getByRole('button').first(),
  ).toBeVisible()
  expect(await tanstackLoaded(page)).toBe(false)
})

test('My list loads its titles without TanStack Query', async ({ page }) => {
  await page.goto('/title/okada-kings')
  await page
    .getByRole('button', { name: /My list/ })
    .first()
    .click()
  await page.goto('/mylist')
  await settled(page)
  await expect(page.locator('main a[href="/title/okada-kings"]').first()).toBeVisible()
  expect(await tanstackLoaded(page)).toBe(false)
})
