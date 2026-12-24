import { expect, test } from '@playwright/test'

import { signUp } from './helpers'

test('the landing email form opens sign-up with the email filled in', async ({ page }) => {
  await page.goto('/')
  await page.locator('#hero-email').fill('new@example.com')
  await page.locator('#hero-email').press('Enter')
  await expect(page).toHaveURL(/\/signup\?email=new%40example\.com/)
  await expect(page.getByLabel('Email')).toHaveValue('new@example.com')
})

test('the splash shows once per session, never with reduced motion', async ({ page, browser }) => {
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-splash', '')
  await page.reload()
  await expect(page.locator('html')).not.toHaveAttribute('data-splash', '')

  const reduced = await browser.newContext({ reducedMotion: 'reduce' })
  const p2 = await reduced.newPage()
  await p2.goto('/')
  await expect(p2.locator('html')).not.toHaveAttribute('data-splash', '')
  await reduced.close()
})

test('the language picker switches the landing copy and remembers it', async ({ page }) => {
  await page.goto('/')
  // In the header from 640 px, at the top of the footer on phones: one is shown at a time.
  const picker = page.getByLabel('Language').filter({ visible: true })
  await expect(picker).toHaveCount(1)
  await picker.selectOption('yo')
  const headline = page.getByRole('heading', { level: 1 })
  await expect(headline).toHaveText('Gbogbo fíìmù máa ń wọni lọ́kàn jù nígbà tí o kò dá wà.', {
    useInnerText: true,
  })
  await page.reload()
  await expect(headline).toHaveText('Gbogbo fíìmù máa ń wọni lọ́kàn jù nígbà tí o kò dá wà.', {
    useInnerText: true,
  })
  await expect(page.locator('html')).toHaveAttribute('lang', 'yo')
})

test('signed-in visitors skip the landing page', async ({ page }) => {
  await signUp(page, { email: 'in@example.com', name: 'Ina', next: '/home' })
  await page.goto('/')
  await expect(page).toHaveURL(/\/home$/)
})

test('a journey scrubs frames on scroll, and “Skip to sign up” jumps to the end', async ({
  page,
}) => {
  await page.goto('/technology')
  const journey = page.getByTestId('journey-one-pixel')
  await expect(journey).toHaveAttribute('data-mode', 'frames')
  const canvas = journey.locator('canvas')
  // Scroll halfway: a frame is drawn on the canvas.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2))
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext('2d')
        if (!ctx || !c.width) return 0
        const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data
        return d[3]
      }),
    )
    .toBe(255)
  await page.getByRole('link', { name: 'Skip to sign up' }).click()
  await expect(page.getByRole('link', { name: 'Create a free account' })).toBeInViewport()
})

test('with reduced motion, journeys cross-fade a few stills instead', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  await page.goto('/together')
  const journey = page.getByTestId('journey-the-tear')
  await expect(journey).toHaveAttribute('data-mode', 'stills')
  await expect(journey.locator('canvas')).toHaveCount(0)
  await expect(journey.locator('img[src*="/s00.webp"]')).toBeAttached()
  await ctx.close()
})

for (const [path, heading] of [
  ['/help', 'Help'],
  ['/privacy', 'Privacy'],
  ['/terms', 'Terms'],
  ['/creators', 'For creators'],
  ['/experience', 'Into the Light: a journey through a projector'],
] as const) {
  test(`${path} renders`, async ({ page }) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeAttached()
    await expect(page.getByRole('navigation', { name: 'Footer' })).toBeVisible()
  })
}

test('marketing pages say the scroll films are placeholders', async ({ page }) => {
  await page.goto('/experience')
  await expect(page.getByText(/scroll films are placeholders/)).toBeVisible()
})
