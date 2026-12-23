import { expect, type Page, test } from '@playwright/test'

// Catalogue flows against the mock API (NEXT_PUBLIC_API_MODE unset = mock).

async function hydrated(page: Page) {
  // Providers mount the device stores after hydration; wait for the app to be interactive.
  await page.waitForFunction(() => document.readyState === 'complete')
}

test('home shows the hero, Top 10, moments, mood panel and curated rows', async ({ page }) => {
  await page.goto('/home')
  await expect(page.getByRole('region', { name: 'Featured titles' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Moments happening now' })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'How do you want to feel tonight?' }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Nollywood spotlight' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Anime', exact: true })).toBeVisible()
  // The coverflow loads as it nears the viewport.
  const top10 = page.getByRole('heading', { name: 'Top 10 in Nigeria today' })
  await top10.scrollIntoViewIfNeeded()
  await expect(page.getByTestId('coverflow-item').first()).toBeVisible()
})

test('a card opens the title modal over home; Escape returns to home', async ({ page }) => {
  await page.goto('/home')
  await hydrated(page)
  // Rows below the fold render as they near the viewport: scroll to the row, then its card.
  await page.getByRole('heading', { name: 'Nollywood spotlight' }).scrollIntoViewIfNeeded()
  const row = page.getByRole('region', { name: 'Nollywood spotlight' })
  const card = row.locator('a[href="/title/okada-kings"]').first()
  await card.scrollIntoViewIfNeeded()
  await card.click()
  const dialog = page.getByRole('dialog', { name: 'Okada Kings' })
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/\/title\/okada-kings$/)
  await expect(dialog.getByRole('link', { name: 'Play' })).toHaveAttribute(
    'href',
    '/watch/okada-kings',
  )
  await expect(dialog.getByRole('heading', { name: 'Where people reacted' })).toBeVisible()
  // Home stays underneath.
  await expect(page.getByRole('region', { name: 'Featured titles' })).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/home$/)
})

test('following a link out of the title modal closes it', async ({ page }) => {
  await page.goto('/home')
  await hydrated(page)
  await page.getByRole('heading', { name: 'Nollywood spotlight' }).scrollIntoViewIfNeeded()
  const card = page
    .getByRole('region', { name: 'Nollywood spotlight' })
    .locator('a[href="/title/okada-kings"]')
    .first()
  await card.scrollIntoViewIfNeeded()
  await card.click()
  const dialog = page.getByRole('dialog', { name: 'Okada Kings' })
  await expect(dialog).toBeVisible()
  const person = dialog.getByRole('region', { name: 'Cast and crew' }).getByRole('link').first()
  await person.scrollIntoViewIfNeeded()
  await person.click()
  await expect(page).toHaveURL(/\/search\?q=/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a direct load of a series renders the full page with seasons and episodes', async ({
  page,
}) => {
  await page.goto('/title/eko-nights')
  await expect(page.getByRole('heading', { level: 1, name: 'Eko Nights' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const episodes = page.getByRole('region', { name: 'Episodes' })
  await expect(episodes.getByRole('listitem')).toHaveCount(6)
  await episodes.getByLabel('Season').selectOption('3')
  await expect(episodes.getByRole('link').first()).toHaveAttribute(
    'href',
    /\/watch\/eko-nights\?episode=.*_s3e1$/,
  )
  // Spoiler reviews stay hidden until asked for. Reviews load as their section nears the
  // viewport (D-052), so scroll there first.
  await page.getByRole('heading', { name: 'Ratings and reviews' }).scrollIntoViewIfNeeded()
  const reveal = page.getByRole('button', { name: /contains spoilers/ })
  await reveal.first().scrollIntoViewIfNeeded()
  await reveal.first().click()
  await expect(page.getByRole('button', { name: /contains spoilers/ })).toHaveCount(0)
})

test('an unknown title is a 404', async ({ page }) => {
  const res = await page.goto('/title/not-a-real-film')
  expect(res?.status()).toBe(404)
  await expect(page.getByRole('heading', { name: 'We couldn’t find that page' })).toBeVisible()
})

test('browse filters live in the URL and narrow the grid; impossible filters show an empty state', async ({
  page,
}) => {
  await page.goto('/series')
  await hydrated(page)
  const grid = page.getByTestId('browse-grid')
  await expect(grid.getByRole('listitem').first()).toBeVisible()
  const all = await grid.getByRole('listitem').count()
  await page.getByLabel('Country or region').selectOption('NG')
  await expect(page).toHaveURL(/country=NG/)
  await expect.poll(() => grid.getByRole('listitem').count()).toBeLessThan(all)
  await expect(grid.locator('a[href="/title/eko-nights"]').first()).toBeVisible()

  await page.getByLabel('Audio language').selectOption('ja')
  await expect(page.getByRole('heading', { name: 'Nothing matches those filters' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(page).toHaveURL(/\/series$/)
  await expect(grid.getByRole('listitem').first()).toBeVisible()
})

test('anime is preset and the mood chips on Discover filter by mood', async ({ page }) => {
  await page.goto('/anime')
  await expect(page.getByRole('heading', { level: 1, name: 'Anime' })).toBeVisible()
  await expect(page.getByLabel('Genre')).toHaveCount(0)
  await expect(
    page.getByTestId('browse-grid').locator('a[href="/title/lantern-fox-of-kori"]').first(),
  ).toBeVisible()

  await page.goto('/discover?mood=scared')
  await expect(page.getByRole('button', { name: 'Scared' })).toHaveAttribute('aria-pressed', 'true')
  await expect(
    page.getByTestId('browse-grid').locator('a[href="/title/ancestors-market"]').first(),
  ).toBeVisible()
})

test('search tolerates typos, remembers recent searches and routes misses to Glow', async ({
  page,
}) => {
  await page.goto('/search')
  await hydrated(page)
  const box = page.getByRole('combobox', { name: /Search titles/ })
  await box.fill('harmatan leters')
  await expect(page).toHaveURL(/q=harmatan/)
  await expect(page.getByText('Including close matches.')).toBeVisible()
  await expect(
    page
      .getByRole('region', { name: 'Titles' })
      .locator('a[href="/title/harmattan-letters"]')
      .first(),
  ).toBeVisible()
  await box.press('Enter')

  await box.fill('')
  await expect(page.getByRole('heading', { name: 'Recent searches' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'harmatan leters', exact: true })).toBeVisible()

  await box.fill('zzqxjv')
  await expect(page.getByRole('heading', { name: /No matches/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ask Glow' })).toHaveAttribute(
    'href',
    '/glow?q=zzqxjv',
  )
})

test('autocomplete is keyboard operable', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard navigation is a desktop concern')
  await page.goto('/search')
  await hydrated(page)
  const box = page.getByRole('combobox', { name: /Search titles/ })
  await box.fill('okada')
  await expect(page.getByRole('option', { name: /Okada Kings/ })).toBeVisible()
  await box.press('ArrowDown')
  await expect(page.getByRole('option', { name: /Okada Kings/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await box.press('Enter')
  await expect(page).toHaveURL(/\/title\/okada-kings$/)
  await expect(page.getByRole('dialog', { name: 'Okada Kings' })).toBeVisible()
})

test('my list: add from the title page, see it on My list, remove it', async ({ page }) => {
  await page.goto('/mylist')
  await expect(page.getByRole('heading', { name: 'Your list is empty' })).toBeVisible()

  await page.goto('/title/saffron-rhythm')
  await hydrated(page)
  const add = page.getByRole('button', { name: 'My list', exact: true })
  await add.click()
  await expect(page.getByRole('button', { name: 'In My list', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await page.goto('/mylist')
  const grid = page.getByTestId('mylist-grid')
  await expect(grid.locator('a[href="/title/saffron-rhythm"]').first()).toBeVisible()
  await page.getByRole('button', { name: 'Series' }).click()
  await expect(page.getByRole('heading', { name: 'No series in your list' })).toBeVisible()
  await page.getByRole('button', { name: 'Movies' }).click()
  await expect(grid.locator('a[href="/title/saffron-rhythm"]').first()).toBeVisible()

  // Survives a reload (device-local).
  await page.reload()
  await expect(
    page.getByTestId('mylist-grid').locator('a[href="/title/saffron-rhythm"]').first(),
  ).toBeVisible()

  await page.goto('/title/saffron-rhythm')
  await hydrated(page)
  await page.getByRole('button', { name: 'In My list', exact: true }).click()
  await page.goto('/mylist')
  await expect(page.getByRole('heading', { name: 'Your list is empty' })).toBeVisible()
})
