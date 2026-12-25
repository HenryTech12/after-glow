import { expect, type Page, test } from '@playwright/test'

// Browse's next page on large screens (D-068, D-069, D-070). Before any input, the next page
// loads only if the first one leaves the screen unfilled: sentinel on screen and nothing to
// scroll. Cards stay near 240 px (up to nine columns), so 1920×1080 is filled by the first page
// and waits for a scroll, while 2560×1440, 4K and portrait monitors fill themselves after idle.

const cards = (page: Page) => page.getByTestId('browse-grid').getByRole('listitem')

async function loadAndIdle(page: Page) {
  await page.goto('/movies')
  await page.waitForFunction(() => document.readyState === 'complete')
  await expect(cards(page).first()).toBeVisible()
  // Past the idle callback's 2.5 s cap, with time for a page to come if one was asked for.
  await page.waitForTimeout(3500)
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)

for (const [width, height] of <[number, number][]>[
  [1920, 1080],
  [1440, 900],
]) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height } })

    test('the first page fills the screen; the next waits for a scroll', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'Desktop monitor sizes')
      await loadAndIdle(page)
      expect(await overflow(page)).toBeGreaterThan(0)
      expect((await cards(page).first().boundingBox())!.width).toBeLessThanOrEqual(260)
      expect(await cards(page).count()).toBe(18)
      await page.mouse.wheel(0, 300)
      await expect.poll(() => cards(page).count()).toBeGreaterThan(18)
    })
  })
}

for (const [width, height] of <[number, number][]>[
  [2560, 1440],
  [3840, 2160],
  [1080, 1920],
  [2160, 3840],
]) {
  test.describe(`unfilled ${width}×${height}`, () => {
    test.use({ viewport: { width, height } })

    test('a screen the first page does not fill loads the next after idle, without input', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'Desktop monitor sizes')
      await page.goto('/movies')
      // The grid streams in after the skeleton: catch the first page as soon as it is shown,
      // reading its card count, the overflow and the sizes in the same frame (the grid element
      // can be replaced a moment later).
      const first = await page.waitForFunction(
        () => {
          const grid = document.querySelector('[data-testid="browse-grid"]')
          const items = grid?.querySelectorAll('li') ?? []
          if (!grid || items.length < 18) return null
          return {
            shown: items.length,
            overflow: document.documentElement.scrollHeight - window.innerHeight,
            gridWidth: grid.getBoundingClientRect().width,
            cardWidth: items[0]!.getBoundingClientRect().width,
          }
        },
        undefined,
        { polling: 'raf' },
      )
      const { shown, overflow: over, gridWidth, cardWidth } = (await first.jsonValue())!
      expect(shown).toBe(18)
      expect(over).toBeLessThanOrEqual(0)
      // Cards near 240 px however wide the screen (D-070).
      expect(cardWidth).toBeLessThanOrEqual(260)
      expect(gridWidth).toBeLessThanOrEqual(2256)
      // No scroll, wheel, touch or key: the page fills the screen by itself.
      await expect.poll(() => cards(page).count(), { timeout: 8000 }).toBeGreaterThan(18)
      await expect(page.getByText('More titles didn’t load')).toHaveCount(0)
    })
  })
}
