import { expect, test } from '@playwright/test'

import { LIVE, createTestUser, signInLive, totp } from './live-helpers'

// Studio's two-step sign-in screen against the real API (spec 13, D-066): turning TOTP on,
// the ten backup codes shown once, signing in on another device with one of them, and a new
// set for a fresh authenticator code.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('an admin turns on two-step sign-in, saves backup codes and uses one', async ({
  page,
  browser,
}, info) => {
  const email = `live-admin-${info.project.name}-${Date.now()}@example.com`
  // An admin without two-step sign-in yet (a role change signing everyone out is in pytest).
  createTestUser(email, { name: 'Ade', roles: ['admin'] })
  await page.goto('/studio')
  await expect(page.getByRole('heading', { name: 'Sign in to Studio' })).toBeVisible()
  await signInLive(page, email, '/studio')

  await expect(page.getByRole('heading', { name: 'Turn on two-step sign-in' })).toBeVisible()
  const secret = (await page.getByTestId('mfa-secret').textContent()) ?? ''
  expect(secret.replace(/\s/g, '')).toMatch(/^[A-Z2-7]{32}$/)
  const turnOn = page.getByRole('button', { name: 'Turn on' })
  await expect(turnOn).toBeDisabled()
  await page.getByLabel('Code').fill('000000')
  await turnOn.click()
  await expect(page.getByText(/code (didn’t|did not) work|not right|invalid/i)).toBeVisible()
  await page.getByLabel('Code').fill(totp(secret))
  await turnOn.click()

  // Ten codes, once; Studio opens only after "I’ve saved these codes".
  await expect(page.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible()
  const codes = await page
    .getByRole('list', { name: 'Backup codes' })
    .getByRole('listitem')
    .allTextContents()
  expect(codes).toHaveLength(10)
  for (const c of codes) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/)
  const proceed = page.getByRole('button', { name: 'Continue to Studio' })
  await expect(proceed).toBeDisabled()
  await page.getByLabel('I’ve saved these codes').check()
  await proceed.click()
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeVisible()
  await expect(page.getByText('10 backup codes left')).toBeVisible()

  // Another device: password, then a backup code instead of the app.
  const other = await browser.newContext()
  const phone = await other.newPage()
  await signInLive(phone, email, '/studio')
  await expect(phone.getByRole('heading', { name: 'Confirm it’s you' })).toBeVisible()
  await phone.getByRole('button', { name: 'Use a backup code' }).click()
  await phone.getByLabel('Backup code').fill(codes[0]!)
  await phone.getByRole('button', { name: 'Confirm' }).click()
  await expect(phone.getByRole('navigation', { name: 'Studio' })).toBeVisible()
  await expect(phone.getByText('9 backup codes left')).toBeVisible()
  await other.close()

  // A used code does not work twice.
  const third = await browser.newContext()
  const tablet = await third.newPage()
  await signInLive(tablet, email, '/studio')
  await tablet.getByRole('button', { name: 'Use a backup code' }).click()
  await tablet.getByLabel('Backup code').fill(codes[0]!)
  await tablet.getByRole('button', { name: 'Confirm' }).click()
  await expect(tablet.getByRole('heading', { name: 'Confirm it’s you' })).toBeVisible()
  await expect(tablet.locator('[role="alert"], [role="status"]').first()).toBeVisible()
  await third.close()

  // New codes need a fresh authenticator code (the next 30 s step: each step works once).
  await page.getByRole('button', { name: 'New backup codes' }).click()
  await page.getByLabel('Code from your authenticator app').fill(totp(secret, Date.now() + 30_000))
  await page.getByRole('button', { name: 'Get new codes' }).click()
  await expect(page.getByRole('heading', { name: 'Save your backup codes' })).toBeVisible()
  const fresh = await page
    .getByRole('list', { name: 'Backup codes' })
    .getByRole('listitem')
    .allTextContents()
  expect(fresh).toHaveLength(10)
  expect(fresh).not.toContain(codes[1])
  await page.getByLabel('I’ve saved these codes').check()
  await page.getByRole('button', { name: 'Continue to Studio' }).click()
  await expect(page.getByText('10 backup codes left')).toBeVisible()
})
