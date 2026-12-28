import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInStudio } from './live-helpers'

// Episodes against the real API, workers and media edge (Increment 9b, D-079): an editor
// makes a series, uploads one episode's cut, schedules it, and publishes the series; a guest
// sees the episode listed as coming and is refused it with its date; once the editor puts it
// out, the guest plays that episode's own cut. The second episode, with no video, stays a
// draft that nobody sees.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')
test.describe.configure({ mode: 'serial' })

const API = `${LIVE}/api/v1`
let video = ''

test.beforeAll(() => {
  video = path.join(mkdtempSync(path.join(tmpdir(), 'afterglow-episode-')), 'stall.webm')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-t',
    '16',
    '-c:v',
    'libvpx-vp9',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-b:v',
    '600k',
    '-c:a',
    'libopus',
    video,
  ])
})

/** A change through the live API from the page, with its CSRF token (D-065). */
async function apiCall(page: Page, method: string, url: string, body: unknown) {
  return page.evaluate(
    async ({ method, url, body, api }) => {
      const s = await fetch(`${api}/auth/session`, { credentials: 'include' })
      const csrf = s.headers.get('x-csrf-token') ?? ''
      const r = await fetch(`${api}${url}`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(body),
      })
      return { status: r.status, text: await r.text() }
    },
    { method, url, body, api: API },
  )
}

test('an episode is uploaded, scheduled, refused until out, then played', async ({
  page,
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one encode is enough')
  test.setTimeout(480_000)
  const email = `live-series-${Date.now()}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Tunde', roles: ['editor'], totpSecret: secret })
  await signInStudio(page, email, secret)

  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  const name = `Market Days ${Date.now()}`
  await dialog.getByLabel('Title').fill(name)
  await dialog.getByRole('radio', { name: 'Series' }).check()
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  const titleId = /\/studio\/titles\/([^/?#]+)/.exec(page.url())?.[1] ?? ''
  expect(titleId).not.toBe('')

  await page.getByRole('button', { name: 'Add episode' }).click()
  await page.getByLabel('Episode 1 title').fill('Opening Stall')
  await page.getByRole('button', { name: 'Add episode' }).click()
  await page.getByLabel('Episode 2 title').fill('Rainy Season')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.getByRole('tab', { name: 'Video' }).click()
  const first = page.getByRole('listitem').filter({ hasText: 'S1 E1 · Opening Stall' })
  await expect(first).toContainText('Draft: hidden from viewers')
  await first.getByRole('button', { name: 'Upload video' }).click()
  await first.getByRole('radio', { name: /I own this film/ }).check()
  await first.getByRole('checkbox', { name: /I confirm this/ }).check()
  await first.getByLabel('Video file').setInputFiles(video)
  await expect(first.getByText('The H.264 ladder is live')).toBeVisible({ timeout: 300_000 })
  await expect(first).toContainText('Video ready')

  // Scheduled a day ahead: the series can publish with it, and it is listed as coming.
  const at = new Date(Date.now() + 86_400_000)
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await first.getByLabel('Release').selectOption('scheduled')
  await first.getByLabel('Comes out at (your time)').fill(local)
  await first.getByRole('button', { name: 'Save release' }).click()
  await expect(first).toContainText('Comes out')

  const now = Date.now()
  const rights = await apiCall(page, 'PUT', `/studio/titles/${titleId}/rights`, {
    licence_type: 'direct_non_exclusive',
    licence_source: 'Made for the Afterglow end-to-end tests',
    licence_proof_url: 'https://example.org/afterglow-e2e-release.pdf',
    owner: 'Afterglow tests',
    starts_at: new Date(now - 86_400_000).toISOString(),
    ends_at: new Date(now + 365 * 86_400_000).toISOString(),
    territory_mode: 'deny',
    territories: [],
    tier: 'free',
    drm_required: false,
    downloads: false,
    clips: false,
    live_commentary: false,
    guest_playback: true,
    translation: false,
    age_ratings: [],
  })
  expect(rights.status, rights.text).toBe(200)
  const published = await apiCall(page, 'POST', `/studio/titles/${titleId}/status`, {
    status: 'published',
  })
  expect(published.status, published.text).toBe(200)
  const series = JSON.parse(published.text) as {
    slug: string
    seasons: { episodes: { id: string }[] }[]
  }
  const episodeId = series.seasons[0]!.episodes[0]!.id

  // A guest: the draft is not listed, the scheduled one is, and it is refused with its date.
  const guest = await browser.newContext()
  const viewer = await guest.newPage()
  await viewer.goto(`/title/${series.slug}`)
  await expect(viewer.getByText('Opening Stall')).toBeVisible()
  await expect(viewer.getByText('Rainy Season')).toHaveCount(0)
  await expect(viewer.getByRole('listitem').filter({ hasText: 'Opening Stall' })).toContainText(
    'Coming',
  )
  await viewer.goto(`/watch/${series.slug}?episode=${episodeId}`)
  await expect(viewer.getByRole('heading', { name: 'Not out yet' })).toBeVisible()
  await expect(viewer.getByRole('alert').locator('time')).toHaveAttribute(
    'datetime',
    new RegExp(`^${at.toISOString().slice(0, 13)}`),
  )

  // Out now: the guest plays the episode's own cut.
  await first.getByLabel('Release').selectOption('published')
  await first.getByRole('button', { name: 'Save release' }).click()
  await expect(first.getByText('Out', { exact: true })).toBeVisible()
  const start = viewer.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/api\/v1\/playback\/ttl_[^/]+$/.test(r.url()),
  )
  await viewer.goto(`/watch/${series.slug}?episode=${episodeId}`)
  const session = (await (await start).json()) as { episode: { id: string } | null }
  expect(session.episode?.id).toBe(episodeId)
  await expect
    .poll(() => viewer.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime), {
      timeout: 30_000,
    })
    .toBeGreaterThan(1)
  await guest.close()
})
