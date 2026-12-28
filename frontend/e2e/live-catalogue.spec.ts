import { randomBytes } from 'node:crypto'

import { expect, test, type Page } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInStudio } from './live-helpers'

// The catalogue on the real API (Increment 5, D-067): pages rendered from Postgres, accent- and
// typo-tolerant search, and a Studio rights change that takes a title out of the viewer's
// region at once (server-enforced, no cache delay).
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

// Each project edits its own seeded title, so desktop and mobile can run side by side. Accounts
// come from the operator command (createTestUser), not the sign-up form.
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

const CACHED = { desktop: 'desert-radio', mobile: 'kente-and-code' } as const
// Node's fetch may try IPv6 first for `localhost`, where the API does not listen.
const API_ROOT = LIVE?.replace(/\/$/, '').replace('//localhost', '//127.0.0.1')

/** How many times the API has answered `route` (its Prometheus counter, all statuses). */
async function apiCalls(route: string): Promise<number> {
  const text = await (await fetch(`${API_ROOT}/metrics`)).text()
  let total = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('afterglow_http_requests_total{') && line.includes(`route="${route}"`)) {
      total += Number(line.split(' ').pop())
    }
  }
  return total
}

/** Two letters the API takes as a territory (it checks the shape, not the list), fresh per run
 * so no earlier run's cache entry answers for it. */
function freshTerritory(not?: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSUVWYZ' // no T or X: XX and T1 mean "unknown"
  for (;;) {
    const code = Array.from(randomBytes(2), (b) => letters[b % letters.length]).join('')
    if (code !== not) return code
  }
}

// @solo: it counts the API's calls per route template, which any title page rendered by another
// worker at the same moment would add to, so CI runs it alone (--grep @solo --workers=1).
test('server renders share cached catalogue answers per scope (D-069) @solo', async ({
  browser,
}, info) => {
  test.skip(!process.env.RENDER_KEY, 'the render cache needs RENDER_KEY on the web server')
  const slug = CACHED[info.project.name as keyof typeof CACHED] ?? CACHED.desktop
  const titleRoute = '/api/v1/titles/{key}'
  // The web server forwards the hosting edge's country header (VIEWER_COUNTRY_HEADER).
  const visit = async (country: string) => {
    const context = await browser.newContext({
      extraHTTPHeaders: { 'x-vercel-ip-country': country },
    })
    const page = await context.newPage()
    await page.goto(`/title/${slug}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await context.close()
  }
  const first = freshTerritory()
  const before = await apiCalls(titleRoute)
  await visit(first)
  const afterFirst = await apiCalls(titleRoute)
  // The first render for this scope asks the API, once (page and metadata share it).
  expect(afterFirst - before).toBe(1)
  const scopes = await apiCalls('/api/v1/catalogue/scope')
  // The same page again for the same scope (a guest in that territory): only the scope is asked.
  await visit(first)
  expect(await apiCalls(titleRoute)).toBe(afterFirst)
  expect(await apiCalls('/api/v1/catalogue/scope')).toBeGreaterThan(scopes)
  // Another territory is another entry: the API is asked again.
  await visit(freshTerritory(first))
  expect(await apiCalls(titleRoute)).toBe(afterFirst + 1)
})

async function openStudioAsAdmin(page: Page, email: string) {
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Ife', roles: ['admin'], totpSecret: secret })
  await signInStudio(page, email, secret)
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
  await expect(rights.getByLabel('Licence type')).toHaveValue('direct_non_exclusive')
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

  // A new title lists what it needs before it can publish (D-088).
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
