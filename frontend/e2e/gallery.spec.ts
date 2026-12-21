import { type Page, expect, test } from '@playwright/test'

// The gallery exercises the 3D kit against the production build (ENABLE_DEV_GALLERY=1).

/** Opens the gallery and waits for hydration, so controls respond to input. */
async function openGallery(page: Page) {
  await page.goto('/dev/gallery')
  await expect(page.locator('[data-ready="true"]')).toBeAttached()
}

/** Console errors, except 404s for app pages that do not exist yet (nav prefetches). */
function collectErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text())
  })
  return errors
}

test('gallery renders the kit without runtime errors and is not indexed', async ({ page }) => {
  const errors = collectErrors(page)
  await openGallery(page)
  await expect(page.getByRole('region', { name: 'Featured titles' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Poster3D variants' })).toBeVisible()
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  // Missing artwork falls back to a gradient, never a broken image.
  await expect(page.getByTestId('fallback-demo').getByTestId('art-fallback')).toBeVisible()
  const broken = await page.evaluate(() =>
    [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src),
  )
  expect(broken).toEqual([])
  expect(errors).toEqual([])
})

test('posters tilt towards a mouse pointer and spring back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Touch devices do not tilt on hover')
  await openGallery(page)
  const card = page.locator('[data-variant="poster2x3"]').first()
  await card.scrollIntoViewIfNeeded()
  const box = (await card.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.1)
  const plane = card.getByTestId('poster-plane')
  await expect(plane).toHaveAttribute('style', /rotateY\(([5-9]|1[0-2])\.?\d*deg\)/)
  await expect(plane).toHaveAttribute('style', /scale\(1\.0[3-6]/)
  await page.mouse.move(0, 0)
  await expect(plane).toHaveAttribute('style', /transform: ?none/)
})

test('touch devices do not tilt and a tap opens the detail', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Phone-only behaviour')
  await openGallery(page)
  const card = page.locator('[data-variant="poster2x3"]').first()
  await card.scrollIntoViewIfNeeded()
  await card.getByRole('link').tap()
  await expect(page.getByRole('dialog', { name: 'Harmattan Letters' })).toBeVisible()
  await expect(card.getByTestId('poster-plane')).not.toHaveAttribute('style', /rotateY\([1-9]/)
})

test('a card opens the detail dialog in place; Escape returns focus', async ({ page }) => {
  await openGallery(page)
  const link = page.getByRole('link', { name: 'Harmattan Letters' })
  await link.scrollIntoViewIfNeeded()
  await link.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Harmattan Letters' })
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/\/dev\/gallery$/)
  await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(link).toBeFocused()
})

test('the Top 10 coverflow moves with the keyboard and buttons', async ({ page }) => {
  await openGallery(page)
  const stage = page.getByRole('group', { name: /Top 10 coverflow/ })
  await stage.scrollIntoViewIfNeeded()
  const centred = stage.locator('[data-centred="true"]')
  await expect(centred.getByRole('link')).toHaveAccessibleName('Number 1: Okada Kings')
  await stage.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(centred.getByRole('link')).toHaveAccessibleName('Number 3: Rain on Euljiro')
  await page.getByRole('button', { name: 'Previous title' }).click()
  await expect(centred.getByRole('link')).toHaveAccessibleName('Number 2: Harmattan Letters')
})

test('the hosting ticket flips to its controls', async ({ page }) => {
  await openGallery(page)
  await page.getByRole('button', { name: 'Controls' }).click()
  await expect(page.getByRole('button', { name: 'Back to code' })).toBeFocused()
  await expect(page.getByRole('switch', { name: 'Lock party' })).toBeVisible()
  await expect(page.locator('section[aria-label="Party ticket"]')).toHaveAttribute('inert', '')
})

test('reduced motion: no tilt, particles or rotation controls', async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openGallery(page)
  await expect(page.getByTestId('policy')).toContainText('Reduced motion:yes')
  await expect(page.getByTestId('hero-particles')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Pause rotation' })).toHaveCount(0)
  if (!isMobile) {
    const card = page.locator('[data-variant="poster2x3"]').first()
    await card.scrollIntoViewIfNeeded()
    const box = (await card.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.1)
    await page.waitForTimeout(400)
    await expect(card.getByTestId('poster-plane')).toHaveAttribute('style', /transform: ?none/)
  }
})

test('Data Saver serves single small rasters and turns motion off', async ({ page }) => {
  await openGallery(page)
  await page.getByLabel('Data mode').selectOption('saver')
  await expect(page.getByTestId('policy')).toContainText('Data Saver in effect:yes')
  await expect(page.locator('[data-variant="poster2x3"]').first()).toHaveAttribute(
    'data-layered',
    'false',
  )
  await expect(
    page.getByTestId('hero-scene').last().locator('source[type="image/avif"]'),
  ).toHaveAttribute('srcset', /^\/art\/[a-z-]+\/backdrop-640\.avif 640w$/)
  await expect(page.getByTestId('hero-particles')).toHaveCount(0)
  // The choice persists across reloads.
  await page.reload()
  await expect(page.locator('[data-ready="true"]')).toBeAttached()
  await expect(page.getByLabel('Data mode')).toHaveValue('saver')
})

test('only one WebGL canvas runs at a time', async ({ page }) => {
  await openGallery(page)
  await expect(page.locator('canvas')).toHaveCount(0)
  const webgl = (await page.getByTestId('policy').textContent())?.includes(
    'WebGL scenes allowed:yes',
  )
  await page.getByRole('radio', { name: 'Glow orb' }).check()
  await page.getByRole('radio', { name: 'Cinema hall' }).check()
  await page.locator('#hall').scrollIntoViewIfNeeded()
  if (webgl) {
    await expect(page.locator('canvas')).toHaveCount(1)
    await expect(page.getByTestId('cinema-hall')).toHaveAttribute('data-mode', 'webgl')
  } else {
    await expect(page.locator('canvas')).toHaveCount(0)
    await expect(page.getByTestId('cinema-hall')).toHaveAttribute('data-mode', 'css')
  }
  await page.getByRole('radio', { name: 'None (CSS only)' }).check()
  await expect(page.locator('canvas')).toHaveCount(0)
})
