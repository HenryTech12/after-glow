import { execFileSync } from 'node:child_process'

import { expect, test } from '@playwright/test'

import { LIVE, createTestUser, signInLive } from './live-helpers'

const BACKEND = process.env.E2E_BACKEND_DIR ?? '../backend'

// The producer dashboard on the real API (D-090, D-091): a producer's live figures with no earnings
// yet, then seeded demo figures for the same account, labelled as demo.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('a producer sees live figures, then labelled demo figures', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  const email = `producer-${Date.now().toString(36)}@example.com`
  createTestUser(email, { name: 'Pat', roles: ['creator'] })
  await signInLive(page, email, '/studio/dashboard')

  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  // The mock always answers with demo figures: no earnings yet means the live API answered.
  await expect(page.getByText('No earnings yet')).toBeVisible()
  await expect(page.getByRole('note')).toHaveCount(0)
  await expect(page.getByText(/No views in this period yet/).first()).toBeVisible()

  execFileSync(
    '.venv/bin/python',
    ['-m', 'app.cli', 'seed-demo-dashboard', email, '--title', 'okada-kings'],
    { cwd: BACKEND, stdio: 'pipe' },
  )
  await page.reload()
  await expect(page.getByRole('note')).toContainText('Demo figures.')
  await expect(page.getByText('Earnings (demo)')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Okada Kings' })).toBeVisible()
  await expect(page.getByRole('img', { name: /Views per day/ })).toBeVisible()
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(page.getByRole('button', { name: '90 days', pressed: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Most-reacted scenes' })).toBeVisible()
  // The audience figures (D-091), demo too: completion, retention and places.
  await expect(page.getByRole('img', { name: /Retention for Okada Kings/ })).toBeVisible()
  await expect(page.getByRole('cell', { name: /^\d+%$/ }).first()).toBeVisible()
  await expect(page.getByText('Nigeria')).toBeVisible()
  await expect(page.getByText('Lagos, NG')).toBeVisible()
  await expect(page.getByText(/Views per day \(Africa\/Lagos\)/)).toBeVisible()
})
