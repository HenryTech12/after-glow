import type { Page } from '@playwright/test'

import { signUp } from './helpers'
import { expect, test } from './test'

// Food ordering with Chowdeck (P5) on the preview's stand-in Chowdeck.

async function linkChowdeck(page: Page) {
  await page.goto('/settings#connected-apps')
  const apps = page.locator('#connected-apps')
  await apps.getByRole('button', { name: 'Link Chowdeck' }).click()
  await expect(page.getByRole('heading', { name: 'Link Afterglow to Chowdeck?' })).toBeVisible()
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect(page).toHaveURL(/chowdeck=linked/)
  await expect(apps.getByText('Chowdeck is linked.')).toBeVisible()
  await expect(apps.getByRole('button', { name: 'Unlink' })).toBeVisible()
}

test('link Chowdeck, order from the title page with an explicit tap, and follow the order', async ({
  page,
}) => {
  await signUp(page, { email: 'ada@example.com', name: 'Ada', next: '/settings' })
  await linkChowdeck(page)

  await page.goto('/title/okada-kings')
  await page.getByRole('button', { name: /^Hungry\?/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Where should it go?' })
  await sheet.getByRole('button', { name: /Home/ }).click()
  await page
    .getByRole('dialog', { name: 'Choose a restaurant' })
    .getByRole('button', { name: /Mama Put/ })
    .click()
  const menu = page.getByRole('dialog', { name: 'Menu' })
  // Glow fills the cart but never orders.
  await menu.getByRole('button', { name: 'Let Glow pick' }).click()
  await expect(menu.getByRole('status')).toContainText(
    'nothing is ordered until you tap Place order',
  )
  await menu.getByRole('button', { name: 'One fewer Ofada rice and ayamase' }).click()
  await menu.getByRole('button', { name: 'One more Party jollof with chicken' }).click()
  await menu.getByRole('button', { name: 'One more Party jollof with chicken' }).click()
  await menu.getByRole('button', { name: 'Review order' }).click()

  const check = page.getByRole('dialog', { name: 'Check your order' })
  await expect(check.getByTestId('food-total')).toHaveText(/10,500\.00/)
  const before = await page.evaluate(() => localStorage.getItem('afterglow-mock-food'))
  expect(JSON.parse(before!).orders).toHaveLength(0)
  await check.getByRole('button', { name: /Place order/ }).click()
  await expect(page.getByText('Order placed and paid.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to the film' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Food: Confirmed' })).toBeVisible()

  // Unlinking forgets the link.
  await page.goto('/settings#connected-apps')
  await page.locator('#connected-apps').getByRole('button', { name: 'Unlink' }).click()
  await expect(page.getByText('Chowdeck is unlinked.')).toBeVisible()
})

test('Hungry? in the player pauses the film and opens the sheet over it', async ({
  page,
  isMobile,
}) => {
  await signUp(page, { email: 'bayo@example.com', name: 'Bayo', next: '/settings' })
  await linkChowdeck(page)
  await page.goto('/watch/okada-kings')
  await page.waitForFunction(
    () => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="player"] video')
      return !!v && !v.paused && v.currentTime > 0.5
    },
    undefined,
    { timeout: 20_000 },
  )
  if (isMobile) {
    if ((await page.getByTestId('player').getAttribute('data-chrome')) === 'hidden')
      await page.getByTestId('player-surface').tap({ position: { x: 200, y: 200 } })
  } else {
    await page.mouse.move(400, 300)
    await page.mouse.move(420, 310)
  }
  await page
    .getByTestId('player')
    .getByRole('button', { name: /^Hungry\?/ })
    .click()
  await expect(
    page.getByTestId('player').getByRole('dialog', { name: 'Where should it go?' }),
  ).toBeVisible()
  expect(
    await page.locator('[data-testid="player"] video').evaluate((v: HTMLVideoElement) => v.paused),
  ).toBe(true)
})

test('guests see no food ordering', async ({ page }) => {
  await page.goto('/title/okada-kings')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Hungry\?/ })).toHaveCount(0)
})
