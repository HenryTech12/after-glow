import { expect, type Page, test } from '@playwright/test'

// Accounts against the real API (Increment 4): the web app built with
// NEXT_PUBLIC_API_LIVE_AREAS=auth, the FastAPI backend at E2E_LIVE_API. Other areas stay on the
// mock and take their identity from the live session. Skipped unless E2E_LIVE_API is set (the
// "e2e-live" CI job starts the backend with Postgres and Redis).
const LIVE = process.env.E2E_LIVE_API
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

const PASSWORD = 'films4ever1'

async function onboard(page: Page) {
  await expect(page.getByRole('heading', { name: 'What do you love watching?' })).toBeVisible()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('button', { name: 'Start watching' }).click()
  await expect(page).not.toHaveURL(/\/onboarding/)
}

test('sign up, keep My list on the server, sign out and back in', async ({ page }, info) => {
  const email = `live-${info.project.name}-${Date.now()}@example.com`
  await page.goto('/signup')
  await page.getByLabel('Your name').fill('Ada')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  const signup = page.waitForResponse((r) => r.url() === `${LIVE}/api/v1/auth/signup`)
  await page.getByRole('button', { name: 'Create account' }).click()
  expect((await signup).status()).toBe(201)
  await expect(page).toHaveURL(/\/verify$/)
  // Real email goes through the worker; the preview inbox is a mock-only aid.
  await expect(page.getByRole('region', { name: 'Preview inbox' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  await onboard(page)

  // The same email again is refused by the server.
  const other = await page.context().browser()!.newPage()
  await other.goto('/signup')
  await other.getByLabel('Your name').fill('Ada')
  await other.getByLabel('Email').fill(email)
  await other.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await other.getByRole('button', { name: 'Create account' }).click()
  await expect(other.getByText('An account with this email already exists.')).toBeVisible()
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
