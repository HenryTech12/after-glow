import { expect, type Page, test } from '@playwright/test'

// Card motion loads on demand (D-054): the browse grid renders without Framer Motion; the tilt
// driver is fetched after `load` on fine pointers only, and the detail modal's artwork flies
// from the card it opened from and back to it.

// Strings that only the shipped code of each piece contains.
const FRAMER = 'framerAppearId'
const TILT_DRIVER = 'deg) rotateY('

/** Scripts the page has loaded so far that contain `marker`. */
async function scriptsWith(page: Page, marker: string): Promise<string[]> {
  return page.evaluate(async (needle) => {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => u.includes('/_next/static/chunks/') && u.endsWith('.js'))
    const hits: string[] = []
    for (const url of urls) {
      const text = await fetch(url).then((r) => r.text())
      if (text.includes(needle)) hits.push(url)
    }
    return hits
  }, marker)
}

test('the browse grid does not wait for the app bundles', async ({ page }) => {
  // Every app and framework script is refused: only the HTML and CSS (with Next's inline
  // streaming script) reach the page, so what renders is the server's grid.
  await page.route('**/_next/static/chunks/*.js', (route) => route.abort())
  await page.goto('/movies')
  await expect(page.locator('main ul a[href^="/title/"]').first()).toBeVisible()
  expect(await page.locator('main ul a[href^="/title/"]').count()).toBeGreaterThanOrEqual(12)
})

test('a phone downloads neither Framer nor the tilt driver up front', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Phone-only behaviour')
  await page.goto('/movies', { waitUntil: 'load' })
  // Past the idle prefetches that follow `load`.
  await page.waitForTimeout(3000)
  expect(await scriptsWith(page, FRAMER)).toEqual([])
  expect(await scriptsWith(page, TILT_DRIVER)).toEqual([])
})

test('a mouse gets the tilt driver after load, without the rest of Framer', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Fine pointers only')
  await page.goto('/movies', { waitUntil: 'load' })
  await expect.poll(() => scriptsWith(page, TILT_DRIVER), { timeout: 5000 }).not.toEqual([])
  expect(await scriptsWith(page, FRAMER)).toEqual([])
  const card = page.locator('[data-variant="poster2x3"]').first()
  const box = (await card.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.1)
  await expect(card.getByTestId('poster-plane')).toHaveAttribute('style', /rotateY\(\d/)
})

test('the modal artwork flies from the card and back to it', async ({ page, isMobile }) => {
  await page.goto('/movies', { waitUntil: 'load' })
  await page.waitForFunction(() => document.readyState === 'complete')
  const card = page.locator('main [data-morph-id]').first()
  const name = await card.getByRole('link').getAttribute('aria-label')
  // Record, every frame, the artwork's computed transform and the card's opacity.
  await page.evaluate(() => {
    const log: string[] = ((window as unknown as { __flight: string[] }).__flight = [])
    const source = document.querySelector<HTMLElement>('main [data-morph-id]')!
    const sample = () => {
      const art = document.querySelector('[role="dialog"] .aspect-video')
      log.push(`card:${getComputedStyle(source).opacity}`)
      if (art) log.push(`art:${getComputedStyle(art).transform}`)
      if (log.length < 400) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  const link = card.getByRole('link')
  if (isMobile) await link.tap()
  else await link.click()
  const dialog = page.getByRole('dialog', { name: name ?? undefined })
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/\/title\//)
  const flight = () => page.evaluate(() => (window as unknown as { __flight: string[] }).__flight)
  // In flight: the card is transparent and the artwork starts scaled to the card's box.
  await expect.poll(async () => (await flight()).includes('card:0')).toBe(true)
  const scaled = (t: string) => {
    const m = /^art:matrix\(([^,]+),/.exec(t)
    return m ? Math.abs(Number(m[1]) - 1) > 0.05 : false
  }
  await expect.poll(async () => (await flight()).some(scaled)).toBe(true)
  // Landed: the artwork is at rest and the card is back behind the dialog.
  await expect
    .poll(async () => (await flight()).filter((t) => t.startsWith('art:')).at(-1))
    .toBe('art:none')
  await expect(card).toHaveCSS('opacity', '1')

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(card).toHaveCSS('opacity', '1')
})
