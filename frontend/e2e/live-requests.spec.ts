import { execFileSync } from 'node:child_process'

import { expect, test } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

const BACKEND = process.env.E2E_BACKEND_DIR ?? '../backend'

// Film requests on the real API (D-092): a viewer asks for a film by name, an editor links the
// demand to a title in Studio, and the arrivals check tells the viewer once.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

test('ask for a film, the Studio links it, and the viewer hears once', async ({
  page,
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.slow()
  const stamp = Date.now().toString(36)
  const film = `Okada Kingdom ${stamp}`
  const viewer = `asker-${stamp}@example.com`
  createTestUser(viewer, { name: 'Ada' })
  await signInLive(page, viewer, `/requests?q=${encodeURIComponent(film)}`)
  const form = page.getByRole('form', { name: 'Request a film' })
  await expect(form.getByLabel('Film name')).toHaveValue(film)
  await form.getByLabel(/Anything that helps/).fill('Saw it in Ibadan')
  await form.getByRole('button', { name: 'Request this film' }).click()
  await expect(page.getByRole('status')).toContainText(`Requested ${film}`)
  const list = page.getByRole('list', { name: 'Your requests' })
  await expect(list.getByText(film)).toBeVisible()
  // A film already here is pointed to rather than requested.
  await page.getByRole('button', { name: 'Ask for another film' }).click()
  await form.getByLabel('Film name').fill('Okada Kings')
  await form.getByRole('button', { name: 'Request this film' }).click()
  await expect(page.getByRole('link', { name: 'Open Okada Kings' })).toBeVisible()

  // An editor sees the demand without who asked, and links it.
  const editor = `editor-${stamp}@example.com`
  const secret = newTotpSecret()
  createTestUser(editor, { name: 'Eddie', roles: ['editor'], totpSecret: secret })
  const studio = await browser.newPage()
  await signInStudio(studio, editor, secret)
  await studio
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Requests' })
    .click()
  await studio.getByRole('textbox', { name: 'Search requests' }).fill(stamp)
  await studio.getByRole('button', { name: 'Search', exact: true }).click()
  const group = studio.getByRole('listitem', { name: film })
  await expect(group.getByText('“Saw it in Ibadan”')).toBeVisible()
  await expect(group).not.toContainText(viewer)
  await group.getByRole('button', { name: 'Link to a title' }).click()
  await group.getByRole('textbox', { name: 'Search the catalogue' }).fill('okada kings')
  await group.getByRole('button', { name: 'Find' }).click()
  await group.getByRole('button', { name: 'Link to Okada Kings' }).first().click()
  await expect(studio.getByRole('status')).toContainText('1 request linked')
  await studio.close()

  // The arrivals check (every minute on the beat; once here) marks it and notifies once.
  const run = () =>
    JSON.parse(
      execFileSync('.venv/bin/python', ['-m', 'app.cli', 'requests-tick'], {
        cwd: BACKEND,
        encoding: 'utf8',
      }),
    ) as { arrived: number }
  expect(run().arrived).toBeGreaterThanOrEqual(1)
  expect(run().arrived).toBe(0)
  await page.goto('/requests')
  await expect(list.getByText('Arrived')).toBeVisible()
  await expect(list.getByRole('link', { name: 'Watch Okada Kings' })).toHaveAttribute(
    'href',
    '/title/okada-kings',
  )
  await page.goto('/notifications')
  await expect(page.getByText('Okada Kings is here')).toHaveCount(1)
})
