import { execFileSync } from 'node:child_process'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type Page, type Route } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Studio direct upload against the real API, MinIO and the media sandbox (D-070, D-071): a real
// ~12 MB video goes straight to storage in two 8 MB parts; the page reloads after the first
// part is stored, the same file is chosen again and only the second part is sent; the worker
// checks the file in the sandbox, then the encoder makes the H.264 ladder (the title can
// publish) and the AV1 ladder, each rendition shown with its own progress; speech-to-text runs
// beside it (D-073), and a creator's own subtitle file goes live.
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

test('an editor uploads a video, reloads halfway, resumes, and it is encoded', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one browser is enough for a 12 MB upload')
  // Two real encodes (H.264, then AV1) in the sandbox.
  test.setTimeout(480_000)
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

  // Only part 2 is sent; then the sandbox checks the file and the encoder takes it.
  const steps = page.getByRole('list', { name: 'Processing steps' })
  await expect(steps).toBeVisible({ timeout: 30_000 })
  await expect(steps.getByRole('listitem').filter({ hasText: 'Check' })).toContainText('Done', {
    timeout: 60_000,
  })
  expect(sent).toEqual([2])
  await expect(page.getByText(/harmattan\.webm · 640×360/)).toBeVisible()

  // The H.264 ladder, rendition by rendition, never above the source: 240p and 360p.
  const renditions = page.getByRole('list', { name: 'Renditions' })
  await expect(renditions).toBeVisible({ timeout: 60_000 })
  await expect(steps.getByRole('listitem').filter({ hasText: 'H.264 ladder' })).toContainText(
    'Done',
    { timeout: 180_000 },
  )
  await expect(
    page.getByText('The H.264 ladder is live: the title can be published.'),
  ).toBeVisible()
  const h264 = renditions.getByRole('listitem').filter({ hasText: 'H.264 360p' })
  await expect(h264).toContainText('640×360')
  await expect(h264).toContainText(/MB · \d+ kbps/)
  // The clip's one audio track has no language tag.
  await expect(
    renditions.getByRole('listitem').filter({ hasText: 'Audio · Audio 1' }),
  ).toContainText('kbps')
  await expect(renditions.getByRole('listitem').filter({ hasText: /^H\.264 480p/ })).toHaveCount(0)
  // Then AV1 on its own queue.
  await expect(steps.getByRole('listitem').filter({ hasText: 'AV1 ladder' })).toContainText(
    'Done',
    { timeout: 180_000 },
  )
  await expect(renditions.getByRole('listitem').filter({ hasText: 'AV1 360p' })).toContainText(
    'kbps',
  )

  // Auto subtitles were made beside the encoder (D-073): faster-whisper in the sandbox heard no
  // speech in the tone, so the draft has no cues, and it is not shown to viewers.
  await page.getByRole('tab', { name: 'Subtitles' }).click()
  const tracks = page.getByRole('list', { name: 'Subtitle tracks' })
  const auto = tracks.getByRole('listitem').filter({ hasText: '(auto)' })
  await expect(auto).toContainText('Auto draft: not shown to viewers', { timeout: 120_000 })
  await expect(auto).toContainText('No speech was found in this audio track.')
  // The creator's own file is live at once.
  const form = page.getByRole('form', { name: 'Upload subtitles' })
  await form.getByLabel('Language code').fill('en')
  await form.getByLabel('File').setInputFiles({
    name: 'harmattan.en.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(
      '1\n00:00:01,000 --> 00:00:02,500\nThe wind came early.\n\n2\n00:00:03,000 --> 00:00:05,000\nSo did the ship.\n',
    ),
  })
  await form.getByRole('button', { name: 'Upload subtitles' }).click()
  await expect(
    page.getByText('English subtitles uploaded (2 cues). They are live for viewers.'),
  ).toBeVisible()
  await expect(tracks.getByRole('listitem').filter({ hasText: /^English \(en\)/ })).toContainText(
    'Uploaded: live',
  )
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
