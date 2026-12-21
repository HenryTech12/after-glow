import { expect, test } from '@playwright/test'

test.describe('offline shell (service worker)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/home')
    // Wait until the service worker is installed, activated and controlling this page.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) =>
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
            once: true,
          }),
        )
      }
    })
    // Visit home again under SW control so the page cache holds it.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Nothing showing yet' })).toBeVisible()
  })

  test('a page visited before still opens offline', async ({ page, context }) => {
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Nothing showing yet' })).toBeVisible()
    await context.setOffline(false)
  })

  test('an unvisited page falls back to the offline screen', async ({ page, context }) => {
    await context.setOffline(true)
    await page.goto('/never-visited-page')
    await expect(page.getByRole('heading', { name: 'You’re offline' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    await context.setOffline(false)
  })

  test('the offline banner appears when the connection drops', async ({ page, context }) => {
    await context.setOffline(true)
    await expect(page.getByRole('status')).toContainText('You’re offline')
    await context.setOffline(false)
    await expect(page.getByRole('status')).toBeHidden()
  })
})
