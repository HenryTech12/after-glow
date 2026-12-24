import { expect, type Page } from '@playwright/test'

export const PASSWORD = 'films4ever'

/** Sign up on the mock API, skip onboarding, and land on `next`. */
export async function signUp(page: Page, opts: { email: string; name: string; next: string }) {
  await page.goto(`/signup?next=${encodeURIComponent(opts.next)}`)
  await page.getByLabel('Your name').fill(opts.name)
  await page.getByLabel('Email').fill(opts.email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  // The account is made when the emailed link is opened (D-066); the preview shows the email.
  await page
    .getByRole('region', { name: 'Preview inbox' })
    .getByRole('link', { name: 'Open the link in this email' })
    .click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('button', { name: 'Start watching' }).click()
  await expect(page).not.toHaveURL(/\/onboarding/)
}

/** "Continue as guest" on Who's watching? signs the device out. */
export async function signOut(page: Page) {
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await expect(page).toHaveURL(/\/home$/)
  await expect(page.locator('html')).not.toHaveAttribute('data-signed', '')
}

export async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}
