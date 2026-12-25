import { expect, test, type Page } from '@playwright/test'

import { LIVE, grantRole, signInLive, signUpLive, totp } from './live-helpers'

// The catalogue on the real API (Increment 5, D-067): pages rendered from Postgres, accent- and
// typo-tolerant search, and a Studio rights change that takes a title out of the viewer's
// region at once (server-enforced, no cache delay).
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

// Each project edits its own seeded title, so desktop and mobile can run side by side. One
// account per project: sign-ups are rate-limited per IP (10 an hour) and CI signs up from one.
const TITLE = {
  desktop: { slug: 'the-last-glacier', name: 'The Last Glacier' },
  mobile: { slug: 'paper-lanterns', name: 'Paper Lanterns' },
} as const

test('guests browse, search and open titles from the real catalogue', async ({ page }) => {
  const api: string[] = []
  page.on('request', (r) => {
    if (r.url().startsWith(`${LIVE}/api/v1/`)) api.push(new URL(r.url()).pathname)
  })
  await page.goto('/home')
  // The hero's first title, as the seeded hero collection orders it.
  await expect(page.getByRole('heading', { name: 'Okada Kings' }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Top 10 in Nigeria today' })).toBeVisible()

  // Typo-tolerant, accent-blind search, answered by the API.
  await page.goto('/search?q=okda%20kngs')
  await expect(page.getByText(/close matches/i)).toBeVisible()
  await expect(page.getByRole('link', { name: /Okada Kings/ }).first()).toBeVisible()
  await page.getByRole('combobox', { name: /Search titles/ }).fill('kori')
  await expect(page.getByRole('link', { name: /The Lantern Fox of Kōri/ }).first()).toBeVisible()
  expect(api).toContain('/api/v1/search')

  await page.goto('/title/okada-kings')
  await expect(page.getByRole('heading', { level: 1, name: 'Okada Kings' })).toBeVisible()
  await expect(page.getByText('Available worldwide.')).toBeVisible()

  await page.goto('/title/no-such-title')
  await expect(page.getByRole('heading', { name: 'We couldn’t find that page' })).toBeVisible()
})

async function openStudioAsAdmin(page: Page, email: string) {
  await signUpLive(page, email, 'Ife')
  grantRole(email, 'admin')
  await signInLive(page, email, '/studio')
  await expect(page.getByRole('heading', { name: 'Turn on two-step sign-in' })).toBeVisible()
  const secret = (await page.getByTestId('mfa-secret').textContent()) ?? ''
  await page.getByLabel('Code').fill(totp(secret))
  await page.getByRole('button', { name: 'Turn on' }).click()
  await page.getByLabel('I’ve saved these codes').check()
  await page.getByRole('button', { name: 'Continue to Studio' }).click()
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeVisible()
}

test('Studio rights take a title out of a region at once; new titles list what they need', async ({
  page,
  browser,
}, info) => {
  const t = TITLE[info.project.name as keyof typeof TITLE] ?? TITLE.desktop
  await openStudioAsAdmin(page, `live-rights-${info.project.name}-${Date.now()}@example.com`)

  const viewerContext = await browser.newContext()
  const viewer = await viewerContext.newPage()
  await viewer.goto(`/title/${t.slug}`)
  await expect(viewer.getByRole('heading', { level: 1, name: t.name })).toBeVisible()

  // Only Ghana: the viewer (in Nigeria, the default territory) loses the title.
  await page.goto(`/studio/titles/${t.slug}`)
  await page.getByRole('tab', { name: 'Rights' }).click()
  const rights = page.getByRole('form', { name: 'Rights' })
  await expect(rights.getByLabel('Licence type')).toHaveValue('owner_permission')
  // Seeded worldwide: a deny list with no territories.
  await expect(rights.getByLabel('Everywhere except these')).toBeChecked()
  await rights.getByLabel('Only these countries').check()
  await rights.getByRole('checkbox', { name: 'Ghana' }).check()
  const saved = page.waitForResponse(
    (r) => r.url().includes('/api/v1/studio/titles/') && r.url().endsWith('/rights'),
  )
  await rights.getByRole('button', { name: 'Save rights' }).click()
  expect((await saved).status()).toBe(200)

  await viewer.reload()
  await expect(viewer.getByRole('heading', { name: 'Not available in your region' })).toBeVisible()
  await viewer.goto(`/search?q=${encodeURIComponent(t.name)}`)
  await expect(viewer.getByRole('link', { name: new RegExp(t.name) })).toHaveCount(0)

  // Back to everywhere: the title returns.
  await page.reload()
  await page.getByRole('tab', { name: 'Rights' }).click()
  await rights.getByLabel('Everywhere except these').check()
  await rights.getByRole('checkbox', { name: 'Ghana' }).uncheck()
  const restored = page.waitForResponse(
    (r) => r.url().includes('/api/v1/studio/titles/') && r.url().endsWith('/rights'),
  )
  await rights.getByRole('button', { name: 'Save rights' }).click()
  expect((await restored).status()).toBe(200)
  await viewer.goto(`/title/${t.slug}`)
  await expect(viewer.getByRole('heading', { level: 1, name: t.name })).toBeVisible()
  await viewerContext.close()

  // A new title lists what it needs before it can publish (D-064).
  await page.goto('/studio/titles?new=1')
  await page.getByLabel('Title', { exact: true }).fill('Ọmọ Ìyá Mi')
  await page.getByRole('button', { name: /^Create/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ọmọ Ìyá Mi' })).toBeVisible()
  await page.getByRole('tab', { name: 'Rights' }).click()
  const note = page.getByRole('note')
  await expect(note).toContainText('Licence type')
  await expect(note).toContainText('Proof of licence')
  await expect(note).toContainText('Processed video')
})
