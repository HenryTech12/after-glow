import { execFileSync } from 'node:child_process'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type Page, type Route } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Studio direct upload against the real API, MinIO and the media sandbox (D-070): a real
// ~12 MB video goes straight to storage in two 8 MB parts; the page reloads after the first
// part is stored, the same file is chosen again and only the second part is sent; the worker
// checks the file in the sandbox and the job waits to encode.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

let video = ''
test.beforeAll(() => {
  // VP9 and Opus (Chromium as Playwright ships it plays WebM, not H.264). Noise at a constant
  // bitrate makes the size predictable: about 11.5 MB for 6 seconds.
  video = path.join(mkdtempSync(path.join(tmpdir(), 'afterglow-upload-')), 'harmattan.webm')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'nullsrc=s=640x360:r=24,geq=random(1)*255:128:128',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-t',
    '6',
    '-c:v',
    'libvpx-vp9',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-b:v',
    '16M',
    '-minrate',
    '16M',
    '-maxrate',
    '16M',
    '-c:a',
    'libopus',
    video,
  ])
})

const isPart = (url: string) => /[?&]partNumber=\d+/.test(url)
const partOf = (url: string) => Number(/[?&]partNumber=(\d+)/.exec(url)?.[1])

async function chooseVideo(page: Page) {
  await page.getByRole('tab', { name: 'Video' }).click()
  await page.getByRole('radio', { name: /I own this film/ }).check()
  await page.getByRole('checkbox', { name: /I confirm this/ }).check()
  await page.getByLabel('Video file').setInputFiles(video)
}

test('an editor uploads a video, reloads halfway, resumes, and the check passes', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one browser is enough for a 12 MB upload')
  test.slow()
  expect(statSync(video).size).toBeGreaterThan(8 * 1024 * 1024)
  const email = `live-uploader-${Date.now()}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Uche', roles: ['editor'], totpSecret: secret })
  await signInStudio(page, email, secret)

  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill(`Harmattan Light ${Date.now()}`)
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name: /Harmattan Light/ })).toBeVisible()
  const titleUrl = page.url()

  // First visit: part 1 goes through; part 2 is held, as if the connection stalled.
  const held: Route[] = []
  const firstStored = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && isPart(r.url()) && partOf(r.url()) === 1,
  )
  await page.route(
    (url) => isPart(url.href),
    async (route) => {
      if (partOf(route.request().url()) === 2) held.push(route)
      else await route.continue()
    },
  )
  await chooseVideo(page)
  const first = await firstStored
  expect(first.status()).toBe(200)
  // Storage exposes the ETag to the web origin (CORS), and the part was signed for its checksum.
  expect(first.headers()['etag']).toBeTruthy()
  expect(first.request().headers()['x-amz-checksum-sha256']).toMatch(/^[A-Za-z0-9+/]{43}=$/)
  await expect.poll(() => held.length).toBe(1)

  // Reload mid-upload: the held request dies with the page (the hold stays until then, so it
  // can never go through). Then choose the same file again.
  page.on('dialog', (d) => void d.accept())
  await page.goto(titleUrl)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  const sent: number[] = []
  page.on('request', (r) => {
    if (r.method() === 'PUT' && isPart(r.url())) sent.push(partOf(r.url()))
  })
  await chooseVideo(page)

  // Only part 2 is sent; then the sandbox checks the file and the job waits to encode.
  const steps = page.getByRole('list', { name: 'Processing steps' })
  await expect(steps).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('Uploaded and checked. Waiting to encode')).toBeVisible({
    timeout: 60_000,
  })
  expect(sent).toEqual([2])
  await expect(steps.getByRole('listitem').filter({ hasText: 'Check' })).toContainText('Done')
  await expect(page.getByText(/harmattan\.webm · 640×360/)).toBeVisible()
})

test('a creator must declare their rights before choosing a file', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the rule is the same on every browser')
  const email = `live-creator-${Date.now()}@example.com`
  // Creators are not staff: no two-step check (spec 13).
  createTestUser(email, { name: 'Cee', roles: ['creator'] })
  await signInLive(page, email, '/studio')
  await expect(page.getByRole('navigation', { name: 'Studio' })).toBeVisible()
  await page.getByRole('link', { name: 'New submission' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill(`Dry Season ${Date.now()}`)
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await page.getByRole('tab', { name: 'Video' }).click()
  await expect(page.getByLabel('Video file')).toBeDisabled()
  await page.getByRole('radio', { name: /hold a licence/ }).check()
  await expect(page.getByLabel('Video file')).toBeDisabled()
  await page.getByRole('checkbox', { name: /I confirm this/ }).check()
  await expect(page.getByLabel('Video file')).toBeEnabled()
})
