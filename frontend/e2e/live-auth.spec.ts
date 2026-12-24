import { expect, test } from '@playwright/test'

import { LIVE, PASSWORD, linkFromEmail, signUpLive } from './live-helpers'

// Accounts against the real API (Increment 4): the web app built with
// NEXT_PUBLIC_API_LIVE_AREAS=auth, the FastAPI backend at E2E_LIVE_API, email through a Celery
// worker into Mailpit. Other areas stay on the mock and take their identity from the live
// session. Skipped unless E2E_LIVE_API is set (the "e2e-live" CI job starts the stack).
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('sign up, keep My list on the server, sign out and back in', async ({ page }, info) => {
  const email = `live-${info.project.name}-${Date.now()}@example.com`
  await signUpLive(page, email)

  // The same email again gets the same answer as a new one, and its owner an email (D-066).
  const other = await page.context().browser()!.newPage()
  await other.goto('/signup')
  await other.getByLabel('Your name').fill('Someone')
  await other.getByLabel('Email').fill(email)
  await other.getByLabel('Password', { exact: true }).fill(PASSWORD)
  const again = other.waitForResponse((r) => r.url() === `${LIVE}/api/v1/auth/signup`)
  await other.getByRole('button', { name: 'Create account' }).click()
  expect((await again).status()).toBe(202)
  await expect(other.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  expect(await linkFromEmail(email, /about signing up/i)).toMatch(/^\/login/)
  await other.close()

  await page.goto('/title/eko-nights')
  const saved = page.waitForResponse(
    (r) => r.url() === `${LIVE}/api/v1/me/watchlist` && r.request().method() === 'PUT',
  )
  await page.waitForFunction(() => document.readyState === 'complete')
  // The button works once the page's islands have loaded; click only while it is not pressed.
  const toggle = page.getByRole('button', { name: /^(In )?My list$/ })
  await expect(async () => {
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 })
  }).toPass()
  const put = await saved
  expect(put.status()).toBe(200)
  // Changes carry the CSRF token from the live session.
  expect(put.request().headers()['x-csrf-token']).toBeTruthy()

  // Sign out (which clears this device's list), then back in: the list comes from the server.
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await expect(page).toHaveURL(/\/home$/)
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('wrong-pass1')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('That email and password do not match.')).toBeVisible()
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await page.goto('/mylist')
  await expect(page.getByRole('link', { name: /Eko Nights/ }).first()).toBeVisible()

  // A mock-served area (Studio titles) sees the live account: signed in, with no role.
  await page.goto('/studio')
  await expect(
    page.getByRole('heading', { name: 'Studio is for staff and creators' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Preview as admin' })).toHaveCount(0)
})

test('sign-in slows down and asks for a human check, then still lets the owner in', async ({
  page,
}, info) => {
  const email = `live-check-${info.project.name}-${Date.now()}@example.com`
  await signUpLive(page, email)
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await expect(page).toHaveURL(/\/home$/)

  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  const password = page.getByLabel('Password', { exact: true })
  const submit = page.getByRole('button', { name: 'Sign in' })
  for (let i = 0; i < 3; i++) {
    await password.fill('wrong-pass1')
    await submit.click()
    await expect(page.getByText('That email and password do not match.')).toBeVisible()
  }
  // No Turnstile key in CI: the API's development check takes the preview box's answer.
  const check = page.getByRole('checkbox', { name: 'I’m not a robot' })
  await expect(check).toBeVisible()
  await check.check()
  await password.fill(PASSWORD)
  await submit.click()
  await expect(page).not.toHaveURL(/\/login/)
  await expect(page.locator('html')).toHaveAttribute('data-signed', '')
})
