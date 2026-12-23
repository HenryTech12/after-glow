import { expect, test } from '@playwright/test'

import { signUp } from './helpers'

test('Glow: a mood gives three picks, each with a reason', async ({ page }) => {
  await page.goto('/home')
  await page.getByRole('link', { name: 'Laughing' }).click()
  await expect(page).toHaveURL(/\/glow\?mood=laughing/)
  const picks = page.getByRole('region', { name: 'Glow’s picks' })
  await expect(picks.getByRole('listitem')).toHaveCount(3)
  await expect(picks.getByText('Why this pick:').first()).toBeVisible()

  await page.getByLabel('Ask Glow').fill('the film where okada riders carry a package across Lagos')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(picks.getByText(/Is it Okada Kings/)).toBeVisible()
})

test('Downloads: guests are asked to sign in', async ({ page }) => {
  await page.goto('/offline')
  await expect(page.getByRole('heading', { name: 'Download with an account' })).toBeVisible()
})

test('download a title, then play it with no connection', async ({ page, context }) => {
  test.slow()
  await signUp(page, { email: 'dee@example.com', name: 'Dee', next: '/title/okada-kings' })
  await page.getByRole('link', { name: 'Download', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Download Okada Kings' })
  await expect(dialog.getByText(/about \d+ MB/).first()).toBeVisible()
  await dialog.getByLabel(/Data Saver · 240p/).check()
  await dialog.getByRole('button', { name: 'Download' }).click()
  const item = page.getByRole('listitem', { name: 'Okada Kings' })
  await expect(item).toContainText('Downloaded', { timeout: 30_000 })
  await expect(item).toContainText('Expires in 30 days')

  // Under the service worker's control, the stored files play offline.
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
  await context.setOffline(true)
  await item.getByRole('button', { name: 'Play' }).click()
  await page.waitForFunction(
    () => {
      const v = document.querySelector('video')
      return !!v && v.currentTime > 1.5
    },
    undefined,
    { timeout: 20_000 },
  )
  await page.getByRole('button', { name: 'Back' }).first().click()
  await context.setOffline(false)
  await item.getByRole('button', { name: 'Delete Okada Kings' }).click()
  await expect(page.getByText('Nothing downloaded yet')).toBeVisible()
})
