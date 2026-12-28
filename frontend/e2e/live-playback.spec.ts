import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type Browser, type Page } from '@playwright/test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Playback against the real API, the media edge and MinIO (Increment 8, D-075): an editor's
// upload is encoded, given rights and a subtitle file, and published; a viewer plays it from
// the edge with a path token that heartbeats renew while the film plays; a refused segment
// renews the token and playback carries on in place; progress and the subtitle language follow
// the viewer to a second device; a third screen meets the stream limit; startup is measured on
// a 4G profile.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')
test.describe.configure({ mode: 'serial' })

const EDGE = process.env.NEXT_PUBLIC_MEDIA_URL ?? 'http://localhost:9100'
const API = `${LIVE}/api/v1`
// Chrome DevTools' 4G presets. The first-frame target (under 2 s) is gated on Fast 4G (9 Mb/s
// down, 1.5 Mb/s up, 60 ms round trip); Slow 4G (1.6 Mb/s, 750 kb/s, 150 ms) is reported.
const PROFILES = {
  'Fast 4G': { latency: 60, downloadThroughput: 9_000_000 / 8, uploadThroughput: 1_500_000 / 8 },
  'Slow 4G': { latency: 150, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8 },
}

let video = ''
let slug = ''
/** Starting playback: POST /playback/{title id}. */
const isStart = (url: string, method: string) =>
  method === 'POST' && /\/api\/v1\/playback\/ttl_[^/]+$/.test(url)

test.beforeAll(() => {
  // 64 s at 640x360, 4-6 s segments: enough for a seek past the buffer. Low motion keeps the
  // encode quick.
  video = path.join(mkdtempSync(path.join(tmpdir(), 'afterglow-play-')), 'harbour.webm')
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
    'sine=frequency=330',
    '-t',
    '64',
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

/** The claims of a media URL's path token (D-075): scope p, session s, expiry e. */
function tokenOf(url: string): { p: string; s: string; e: number } {
  const token = /\/m\/([^/]+)\//.exec(new URL(url).pathname)?.[1] ?? ''
  return JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString()) as {
    p: string
    s: string
    e: number
  }
}

async function videoTime(page: Page) {
  return page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)
}

/** Brings the controls back (they hide after 3 s of playback). */
async function showControls(page: Page) {
  await page.mouse.move(400, 300)
  await page.mouse.move(420, 310)
}

async function playing(page: Page, past: number) {
  await expect.poll(() => videoTime(page), { timeout: 30_000 }).toBeGreaterThan(past)
}

async function viewer(browser: Browser, email: string) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInLive(page, email)
  return { context, page }
}

test('an editor publishes an encoded title with rights and subtitles', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one encode is enough')
  test.setTimeout(420_000)
  const email = `live-publisher-${Date.now()}@example.com`
  const secret = newTotpSecret()
  createTestUser(email, { name: 'Bisi', roles: ['editor'], totpSecret: secret })
  await signInStudio(page, email, secret)

  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  const name = `Harbour Lights ${Date.now()}`
  await dialog.getByLabel('Title').fill(name)
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  const titleId = /\/studio\/titles\/([^/?#]+)/.exec(page.url())?.[1] ?? ''
  expect(titleId).not.toBe('')

  await page.getByRole('tab', { name: 'Video' }).click()
  await page.getByRole('radio', { name: /I own this film/ }).check()
  await page.getByRole('checkbox', { name: /I confirm this/ }).check()
  await page.getByLabel('Video file').setInputFiles(video)
  await expect(page.getByText('The H.264 ladder is live: the title can be published.')).toBeVisible(
    { timeout: 300_000 },
  )

  // A creator's own subtitle file, live at once (D-073), with one long cue to see on screen.
  await page.getByRole('tab', { name: 'Subtitles' }).click()
  const form = page.getByRole('form', { name: 'Upload subtitles' })
  await form.getByLabel('Language code').fill('en')
  await form.getByLabel('File').setInputFiles({
    name: 'harbour.en.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:00,500 --> 00:01:03,000\nThe lights came on one by one.\n'),
  })
  await form.getByRole('button', { name: 'Upload subtitles' }).click()
  await expect(page.getByText(/English subtitles uploaded \(1 cue/)).toBeVisible()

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
    guest_playback: false,
    translation: false,
    age_ratings: [],
  })
  expect(rights.status, rights.text).toBe(200)
  const published = await apiCall(page, 'POST', `/studio/titles/${titleId}/status`, {
    status: 'published',
  })
  expect(published.status, published.text).toBe(200)
  slug = (JSON.parse(published.text) as { slug: string }).slug
})

test('a viewer plays from the edge; tokens renew mid-film; progress and subtitles follow them', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop' || !slug, 'needs the published title')
  test.setTimeout(240_000)
  const email = `live-viewer-${Date.now()}@example.com`
  createTestUser(email, { name: 'Tolu' })
  const phone = await viewer(browser, email)
  const page = phone.page

  const media: string[] = []
  page.on('request', (r) => {
    if (r.url().startsWith(EDGE)) media.push(r.url())
  })
  let starts = 0
  page.on('request', (r) => {
    if (isStart(r.url(), r.method())) starts += 1
  })
  // The edge refuses one segment mid-film, as it would once a token has run out.
  const third = /\/h264_\d+p\/seg_00002\.m4s$/
  let refused = 0
  let refusedAt = 0
  let retried = 0
  const beats: number[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/heartbeat')) beats.push(Date.now())
  })
  page.on('response', (r) => {
    if (third.test(r.url()) && r.status() !== 403) retried = r.status()
  })
  await page.route(third, async (route) => {
    if (refused > 0) return route.continue()
    refused += 1
    refusedAt = Date.now()
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: '{"error":{"code":"MEDIA_TOKEN_EXPIRED","message":"expired"}}',
    })
  })
  const started = page.waitForResponse((r) => isStart(r.url(), r.request().method()))
  await page.goto(`/watch/${slug}`)
  const start = await started
  expect(start.status()).toBe(200)
  const session = (await start.json()) as { session_id: string; token: string; poster_url: string }
  // The poster is a frame of the film, from the edge, there before the first segment plays.
  expect(session.poster_url).toContain(`${EDGE}/m/`)
  await expect(page.locator('video')).toHaveAttribute('poster', /\/posters\//)
  await playing(page, 1)
  await showControls(page)
  await page.getByRole('button', { name: 'Quality and speed' }).click()
  await expect(page.getByTestId('quality-status')).toContainText(/Playing \d+p \(H\.264\)/)
  await page.keyboard.press('Escape')
  // Every media request went to the edge with a token for this session, scoped to this title's
  // asset; none went to the API.
  expect(media.length).toBeGreaterThan(2)
  const scope = tokenOf(media[0] ?? '').p
  expect(scope).toMatch(/^titles\/ttl_[0-9a-f]+\/ast_[0-9a-f]+$/)
  for (const u of media) {
    const t = tokenOf(u)
    expect(t.s).toBe(session.session_id)
    expect(t.p).toBe(scope)
    expect(new URL(u).pathname.startsWith(`/m/`)).toBe(true)
    expect(new URL(u).pathname).toContain(`/${scope}/`)
  }

  // Subtitles: the creator's file; the choice is remembered for this profile.
  await showControls(page)
  await page.getByRole('button', { name: 'Subtitles and audio' }).click()
  const panel = page.getByRole('dialog', { name: 'Subtitles and audio' })
  const saved = page.waitForResponse((r) => r.url() === `${API}/me/playback-preferences`)
  await panel.getByText('English', { exact: true }).click()
  expect((await saved).status()).toBe(200)
  await expect(page.getByTestId('player-caption')).toContainText('The lights came on')
  await page.keyboard.press('Escape')

  // A heartbeat (every 15 s here) renews the token; later requests carry the new one.
  const beat = await page.waitForResponse(
    (r) => r.url() === `${API}/playback/sessions/${session.session_id}/heartbeat`,
    { timeout: 30_000 },
  )
  expect(beat.status()).toBe(200)
  const renewed = ((await beat.json()) as { token: string }).token
  expect(renewed).not.toBe(session.token)

  // The edge refused the third video segment as if the token had run out (set up before the
  // page loaded): the player renewed the token with a heartbeat and played on past it, in the
  // same session (one start only), with no message.
  await playing(page, 20)
  expect(refused).toBe(1)
  // Renewed at once, not at the next 15 s beat; then the same segment again, with the new token.
  expect(beats.some((t) => t >= refusedAt && t - refusedAt < 3000)).toBe(true)
  expect(retried).toBe(200)
  expect(starts).toBe(1)
  await expect(page.getByText('Playback stopped')).toHaveCount(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })

  // Progress reaches the server; a second device resumes there, captions already on English.
  await page.locator('video').evaluate((v: HTMLVideoElement) => v.pause())
  const at = await videoTime(page)
  let stored = 0
  await expect
    .poll(
      async () => {
        const r = await page.evaluate(
          async (api) => (await fetch(`${api}/me/library`, { credentials: 'include' })).json(),
          API,
        )
        const p = (r as { progress: { slug: string; position_sec: number }[] }).progress.find(
          (e) => e.slug === slug,
        )
        stored = p?.position_sec ?? 0
        return stored
      },
      { timeout: 30_000 },
    )
    // Heartbeats carry the position every 15 s here; the one after the pause has the last word.
    .toBeGreaterThanOrEqual(Math.floor(at) - 1)
  const laptop = await viewer(browser, email)
  await expect(laptop.page.getByRole('heading', { name: /Continue watching/ })).toBeVisible({
    timeout: 20_000,
  })
  await expect(laptop.page.getByRole('link', { name: /Harbour Lights/ }).first()).toBeVisible()
  await laptop.page.goto(`/watch/${slug}`)
  await playing(laptop.page, stored - 1)
  await expect(laptop.page.getByTestId('player-caption')).toContainText('The lights came on')

  // Two screens play; a third is told why it cannot, and plays once one stops.
  const tablet = await viewer(browser, email)
  await tablet.page.goto(`/watch/${slug}`)
  await expect(tablet.page.getByRole('heading', { name: 'Too many screens' })).toBeVisible()
  await expect(tablet.page.getByText(/already watching on 2 screens/)).toBeVisible()
  // Leaving the page ends its stream at once (a beacon on pagehide). The laptop leaves: the
  // phone's page intercepts requests (page.route above), and Playwright can drop a request
  // sent by a page that is going away while interception is on. Playwright does not report the
  // beacon either, so the tablet simply tries again.
  await laptop.page.goto('about:blank')
  await expect(async () => {
    await tablet.page.getByRole('button', { name: 'Try again' }).click({ timeout: 1000 })
    await expect(tablet.page.locator('video')).toBeAttached({ timeout: 2000 })
  }).toPass({ timeout: 15_000 })
  await playing(tablet.page, 1)
  await laptop.context.close()
  await tablet.context.close()
  await phone.context.close()
})

/** One cold start on a throttled link: a fresh account and browser, nothing cached. Returns the
 * time from the start of navigation to the first frame the player presents. */
async function firstFrame(browser: Browser, link: (typeof PROFILES)['Fast 4G']) {
  const email = `live-startup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
  createTestUser(email, { name: 'Kemi' })
  const { context, page } = await viewer(browser, email)
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const v = document.querySelector('video')
      if (v && !v.dataset.timed) {
        v.dataset.timed = '1'
        v.requestVideoFrameCallback((now) => {
          ;(window as unknown as { __firstFrame?: number }).__firstFrame ??= now
        })
      }
    }).observe(document, { childList: true, subtree: true })
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...link })
  await page.goto(`/watch/${slug}`)
  const at = await page.waitForFunction(
    () => (window as unknown as { __firstFrame?: number }).__firstFrame,
    undefined,
    { timeout: 20_000 },
  )
  const ms = Math.round(Number(await at.jsonValue()))
  await context.close()
  return ms
}

test('first frame on 4G profiles', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop' || !slug, 'needs the published title')
  test.setTimeout(240_000)
  const medians: Record<string, number> = {}
  for (const [name, link] of Object.entries(PROFILES)) {
    const runs: number[] = []
    for (let i = 0; i < 5; i++) runs.push(await firstFrame(browser, link))
    runs.sort((a, b) => a - b)
    medians[name] = runs[2] ?? 0
    console.warn(`first frame on ${name}: ${runs.join(', ')} ms (median ${medians[name]} ms)`)
    test.info().annotations.push({ type: `first-frame-${name}`, description: runs.join(',') })
  }
  // The target (owner's Increment 8 brief): under 2 s on 4G. Slow 4G is reported only.
  expect(medians['Fast 4G']).toBeLessThan(2000)
})
