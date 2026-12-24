import { expect, type Page, test } from '@playwright/test'

// Accounts, profiles and the guest merge against the mock API (D-039). Each test starts with a
// fresh browser context, so a fresh mock "server".

const PASSWORD = 'films4ever'

async function fillSignup(page: Page, name: string, email: string) {
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
}

/** Skips through onboarding with the suggested data mode. */
async function finishOnboarding(page: Page) {
  await expect(page.getByRole('heading', { name: 'What do you love watching?' })).toBeVisible()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Skip' }).click()
  await expect(page.getByRole('heading', { name: 'How should we use your data?' })).toBeVisible()
  await page.getByRole('button', { name: 'Start watching' }).click()
  // The profile is saved before the page moves on; leaving earlier would skip the save.
  await expect(page).not.toHaveURL(/\/onboarding/)
}

async function signUpAndOnboard(page: Page, name = 'Ada', email = 'ada@example.com', next = '') {
  await page.goto(`/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`)
  await fillSignup(page, name, email)
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  // The account is made when the emailed link is opened (D-066); the preview shows the email.
  await page
    .getByRole('region', { name: 'Preview inbox' })
    .getByRole('link', { name: 'Open the link in this email' })
    .click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  await finishOnboarding(page)
}

/** "Continue as guest" on Who's watching? signs the device out. */
async function signOut(page: Page) {
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Continue as guest' }).click()
  await expect(page).toHaveURL(/\/home$/)
  await expect(page.locator('html')).not.toHaveAttribute('data-signed', '')
}

test('sign up, verify the email from the preview inbox, onboard, and stay signed in', async ({
  page,
  isMobile,
}) => {
  await page.goto('/signup')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('Enter your name.')).toBeVisible()
  await expect(page.getByText('Enter your email address.')).toBeVisible()
  await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true')

  await fillSignup(page, 'Ada', 'ada@example.com')
  // The same answer whether or not the address has an account (D-066); the link makes it.
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  await expect(page.getByText('ada@example.com', { exact: true })).toBeVisible()
  const inbox = page.getByRole('region', { name: 'Preview inbox' })
  await expect(inbox.getByText('Verify your email for Afterglow')).toBeVisible()
  await inbox.getByRole('link', { name: 'Open the link in this email' }).click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()

  await expect(page).toHaveURL(/\/onboarding$/)
  const drama = page.getByRole('button', { name: 'Drama' })
  await drama.click()
  await expect(drama).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Nigeria' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Skip' }).click()
  await page.getByText('Data Saver', { exact: true }).click()
  await page.getByRole('button', { name: 'Start watching' }).click()
  await expect(page).toHaveURL(/\/home$/)
  expect(await page.evaluate(() => localStorage.getItem('afterglow:preferences'))).toContain(
    '"dataMode":"saver"',
  )

  await expect(page.locator('html')).toHaveAttribute('data-signed', '')
  if (!isMobile) {
    await expect(page.getByRole('link', { name: 'Profile and settings' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeHidden()
  }
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-signed', '')
  await expect(page.locator('html')).toHaveAttribute('data-avatar', 'ember')
})

test('a taken email gets the same answer; repeated failures ask for a human check', async ({
  page,
}) => {
  await signUpAndOnboard(page)
  await signOut(page)

  // Signing up again with the same address looks like a new sign-up (D-066).
  await page.goto('/signup')
  await fillSignup(page, 'Someone', 'ada@example.com')
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  const inbox = page.getByRole('region', { name: 'Preview inbox' })
  await expect(inbox.getByText('About signing up for Afterglow')).toBeVisible()

  await page.goto('/login')
  await page.getByLabel('Email').fill('ada@example.com')
  const password = page.getByLabel('Password', { exact: true })
  const submit = page.getByRole('button', { name: 'Sign in' })
  for (let i = 0; i < 3; i++) {
    await password.fill('wrong-pass1')
    await submit.click()
    await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible()
  }
  // No lockout: after the check, the right password still works.
  const check = page.getByRole('checkbox', { name: 'I’m not a robot' })
  await expect(check).toBeVisible()
  await password.fill(PASSWORD)
  await submit.click()
  await expect(page.getByRole('alert').filter({ hasText: 'Complete the check' })).toBeVisible()
  await check.check()
  await submit.click()
  await expect(page.locator('html')).toHaveAttribute('data-signed', '')
})

test('a guest’s list merges into the new account, and comes back after signing in again', async ({
  page,
}) => {
  await page.goto('/title/okada-kings')
  await page.getByRole('button', { name: 'My list', exact: true }).click()
  await expect(page.getByRole('button', { name: 'In My list', exact: true })).toBeVisible()

  await signUpAndOnboard(page, 'Ada', 'ada@example.com', '/mylist')
  await expect(page).toHaveURL(/\/mylist$/)
  await expect(page.getByText('Saved to your profile.')).toBeVisible()
  await expect(page.getByRole('link', { name: /Okada Kings/ }).first()).toBeVisible()

  await signOut(page)
  await page.goto('/mylist')
  await expect(page.getByRole('link', { name: /Okada Kings/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Create a free account' })).toBeVisible()

  await page.goto('/login?next=%2Fmylist')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/mylist$/)
  await expect(page.getByRole('link', { name: /Okada Kings/ }).first()).toBeVisible()
})

test('sign-in errors, and a next link to another site lands on Home', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Enter your email address.')).toBeVisible()
  await expect(page.getByText('Enter your password.')).toBeVisible()

  await signUpAndOnboard(page)
  await signOut(page)

  await page.goto('/login?next=https%3A%2F%2Fevil.example%2F')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill('wrong-pass1')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toHaveText(
    'That email and password do not match.',
  )

  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/localhost:\d+\/home$/)
})

test('who’s watching: a kids profile plays only titles within its age limit', async ({ page }) => {
  await signUpAndOnboard(page)
  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Add profile' }).click()
  await page.getByLabel('Name').fill('Tolu')
  await page.locator('label', { has: page.getByRole('radio', { name: 'Leaf' }) }).click()
  await page.getByLabel(/Kids profile/).check()
  await page.getByRole('button', { name: 'Add profile' }).click()

  await page.getByRole('button', { name: 'Tolu, kids profile' }).click()
  await finishOnboarding(page)
  await expect(page).toHaveURL(/\/home$/)
  await expect(page.locator('html')).toHaveAttribute('data-avatar', 'leaf')

  await page.goto('/watch/okada-kings')
  await expect(page.getByRole('heading', { name: 'Not available on this profile' })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)

  await page.goto('/watch/lantern-fox-of-kori')
  await page.waitForFunction(
    () => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="player"] video')
      return !!v && v.currentTime > 0.5
    },
    undefined,
    { timeout: 20_000 },
  )

  await page.goto('/profiles')
  await page.getByRole('button', { name: 'Manage profiles' }).click()
  await page.getByRole('button', { name: 'Edit Tolu' }).click()
  await page.getByRole('button', { name: 'Delete profile' }).click()
  await page.getByRole('button', { name: 'Delete Tolu' }).click()
  await expect(page.getByRole('button', { name: 'Edit Ada' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit Tolu' })).toHaveCount(0)
})

test('a guest stopped at a members title signs up and lands back in the player', async ({
  page,
}) => {
  await page.goto('/watch/owambe-season')
  await page.getByRole('link', { name: 'Create free account' }).click()
  await expect(page).toHaveURL(/\/signup\?next=%2Fwatch%2Fowambe-season$/)
  await fillSignup(page, 'Ada', 'ada@example.com')
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  // The account is made when the emailed link is opened (D-066); the preview shows the email.
  await page
    .getByRole('region', { name: 'Preview inbox' })
    .getByRole('link', { name: 'Open the link in this email' })
    .click()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.getByRole('link', { name: 'Continue', exact: true }).click()
  await finishOnboarding(page)
  await expect(page).toHaveURL(/\/watch\/owambe-season$/)
  await page.waitForFunction(
    () => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="player"] video')
      return !!v && v.currentTime > 0.5
    },
    undefined,
    { timeout: 20_000 },
  )
})

test('forgot password: the reset link sets a new password and the old one stops working', async ({
  page,
}) => {
  await signUpAndOnboard(page)
  await signOut(page)

  await page.goto('/forgot')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByRole('button', { name: 'Send link' }).click()
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  const inbox = page.getByRole('region', { name: 'Preview inbox' })
  await expect(inbox.getByText('Reset your Afterglow password')).toBeVisible()
  await inbox.getByRole('link', { name: 'Open the link in this email' }).first().click()

  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
  await page.getByLabel('New password', { exact: true }).fill('newfilms5')
  await page.getByLabel('Confirm new password').fill('newfilms6')
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('The passwords do not match.')).toBeVisible()
  await page.getByLabel('Confirm new password').fill('newfilms5')
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible()

  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toHaveText(
    'That email and password do not match.',
  )
  await page.getByLabel('Password', { exact: true }).fill('newfilms5')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/home$/)
})

test('Google sign-in (preview) creates a verified account', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('link', { name: 'Continue with Google' }).click()
  await expect(page.getByRole('heading', { name: 'Google sign-in (preview)' })).toBeVisible()
  await page.getByLabel('Name').fill('Kemi')
  await page.getByLabel('Email').fill('kemi@example.com')
  await page.getByRole('button', { name: 'Continue' }).click()
  await finishOnboarding(page)
  await expect(page).toHaveURL(/\/home$/)
  await page.goto('/verify')
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
})
