import { expect, type Page, test } from '@playwright/test'
import { signUp } from './helpers'

// The player against the mock API and the original sample stream (public/media). These run as
// a guest, so they use titles marked Free to watch; signed-in playback is in auth.spec.ts.

const MOVIE = 'okada-kings'
const SERIES = 'danfo-diaries'
const MEMBERS_ONLY = 'owambe-season'

const videoTime = (page: Page) =>
  page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)

async function playingPast(page: Page, seconds: number) {
  await page.waitForFunction(
    (s) => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="player"] video')
      return !!v && !v.paused && v.currentTime > s
    },
    seconds,
    { timeout: 20_000 },
  )
}

/** Brings the controls back (they hide after 3 s of playback). */
async function showControls(page: Page, isMobile: boolean) {
  if (isMobile) {
    if ((await page.getByTestId('player').getAttribute('data-chrome')) === 'hidden') {
      await page.getByTestId('player-surface').tap({ position: { x: 200, y: 200 } })
    }
  } else {
    await page.mouse.move(400, 300)
    await page.mouse.move(420, 310)
  }
}

test('a guest plays a free title from its page, with adaptive quality and data modes', async ({
  page,
}) => {
  await page.goto(`/title/${MOVIE}`)
  await page.getByRole('link', { name: 'Play', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/watch/${MOVIE}$`))
  await expect(page.getByRole('heading', { name: 'Okada Kings' })).toBeAttached()
  await playingPast(page, 1)

  await showControls(page, false)
  await page.getByRole('button', { name: 'Quality and speed' }).click()
  const panel = page.getByRole('dialog', { name: 'Quality and speed' })
  for (const mode of ['Auto', 'Data Saver', 'Standard', 'High Quality', 'Best Available']) {
    await expect(panel.getByText(mode, { exact: true })).toBeVisible()
  }
  // Every mode states what an hour costs, from the stream's measured bitrates.
  await expect(panel.getByText(/up to [\d.]+ (GB|MB)\/h/)).toHaveCount(5)
  await expect(page.getByTestId('quality-status')).toContainText(/Playing \d+p \((H\.264|AV1)\)/)
  await panel.getByText('Data Saver', { exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  // The choice is the app-wide data mode preference.
  expect(await page.evaluate(() => localStorage.getItem('afterglow:preferences'))).toContain(
    '"dataMode":"saver"',
  )
})

test('progress is saved on the device: Resume on the title page and Continue watching on Home', async ({
  page,
}) => {
  await page.goto(`/watch/${MOVIE}?t=20`)
  await playingPast(page, 22)
  await page.goto(`/title/${MOVIE}`)
  await expect(page.getByRole('link', { name: 'Resume' })).toHaveAttribute(
    'href',
    `/watch/${MOVIE}`,
  )
  await expect(page.getByTestId('resume-progress')).toContainText('left')
  await expect(page.getByRole('link', { name: 'Start over' })).toHaveAttribute(
    'href',
    `/watch/${MOVIE}?t=0`,
  )

  await page.goto('/home')
  const row = page.getByRole('region', { name: 'Continue watching' })
  await expect(row.locator(`a[href="/title/${MOVIE}"]`).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Because you watched Okada Kings' })).toBeVisible()

  // Opening the title again resumes where it stopped.
  await page.goto(`/watch/${MOVIE}`)
  await playingPast(page, 1)
  expect(await videoTime(page)).toBeGreaterThanOrEqual(20)
})

test('signed in, the row is “Continue watching for {profile name}”', async ({ page }) => {
  await signUp(page, { email: 'row@example.com', name: 'Temi', next: '/home' })
  await page.goto(`/watch/${MOVIE}?t=20`)
  await playingPast(page, 22)
  await page.goto('/home')
  const row = page.getByRole('region', { name: 'Continue watching for Temi' })
  await expect(row.locator(`a[href="/title/${MOVIE}"]`).first()).toBeVisible()
})

test('Home shows no personal rows and reserves no space on a first visit', async ({ page }) => {
  await page.goto('/home')
  await expect(page.getByRole('heading', { name: 'Moments happening now' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Continue watching' })).toHaveCount(0)
  for (const slot of await page.locator('.personal-slot').all()) {
    await expect(slot).toBeHidden()
  }
})

test('series: next-episode countdown, then Skip recap on the next episode', async ({
  page,
  isMobile,
}) => {
  await page.goto(`/watch/${SERIES}?t=48`)
  await expect(page.getByText('S1:E1')).toBeAttached()
  const next = page.getByRole('region', { name: 'Next episode' })
  await expect(next).toBeVisible({ timeout: 20_000 })
  await expect(next).toContainText(/S1:E2/)
  await expect(next).toContainText(/Playing in \d+ s/)
  await next.getByRole('button', { name: 'Play now' }).click()
  await expect(page).toHaveURL(/episode=.*_s1e2$/)
  await expect(page.getByText('S1:E2')).toBeAttached()

  // Episode 2 has a recap after the intro: skip both.
  await playingPast(page, 0.5)
  await showControls(page, isMobile)
  await page.getByRole('button', { name: 'Skip intro' }).click()
  await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(8)
  await page.getByRole('button', { name: 'Skip recap' }).click()
  await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(16)
})

test('subtitles: tracks by priority, then an auto-translation prepared on request', async ({
  page,
  isMobile,
}) => {
  await page.goto(`/watch/${MOVIE}?t=16`)
  await playingPast(page, 16.2)
  await showControls(page, isMobile)
  await page.getByRole('button', { name: 'Subtitles and audio' }).click()
  const panel = page.getByRole('dialog', { name: 'Subtitles and audio' })
  const options = panel.locator('fieldset').first().locator('label')
  await expect(options).toHaveText(['Off', 'English', 'FrançaisAuto-generated'])
  await panel.getByText('English', { exact: true }).click()
  await expect(page.getByTestId('player-caption')).toContainText('sample stream')

  await panel.getByRole('button', { name: 'Español' }).click()
  await expect(panel.getByText('Preparing…')).toBeVisible()
  // Playback carries on while the translation is prepared.
  const before = await videoTime(page)
  await expect(panel.getByText('Español', { exact: true })).toBeVisible({ timeout: 10_000 })
  expect(await videoTime(page)).toBeGreaterThan(before)
  await expect(panel.getByRole('radio', { name: /Español/ })).toBeChecked()
  await expect(page.getByTestId('player-caption')).toContainText(/[a-zA-Z]/)
})

test('keyboard shortcuts and controls that hide after 3 s', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Keyboard and pointer-hover behaviour is desktop-only')
  await page.goto(`/watch/${MOVIE}?t=10`)
  await playingPast(page, 10.2)
  await expect(page.getByTestId('player')).toHaveAttribute('data-chrome', 'hidden', {
    timeout: 6_000,
  })
  await page.keyboard.press('k')
  await expect(page.getByRole('button', { name: 'Play' }).first()).toBeVisible()
  await expect(page.getByTestId('player')).toHaveAttribute('data-chrome', 'shown')
  const t = await videoTime(page)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(t + 9.5)
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => videoTime(page)).toBeLessThan(t + 1)
  await page.keyboard.press('m')
  await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible()
})

test('double tap on the right side seeks forward on touch screens', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch gesture')
  await page.goto(`/watch/${MOVIE}?t=10`)
  await playingPast(page, 10.2)
  const surface = page.getByTestId('player-surface')
  const box = await surface.boundingBox()
  if (!box) throw new Error('no player surface')
  const t = await videoTime(page)
  const at = { x: box.width * 0.85, y: box.height / 2 }
  await surface.tap({ position: at })
  await surface.tap({ position: at })
  await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(t + 9)
})

test('the seek bar previews thumbnails and seeks', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Hover preview is for pointers')
  await page.goto(`/watch/${MOVIE}`)
  await playingPast(page, 0.5)
  await showControls(page, false)
  const seek = page.getByRole('slider', { name: 'Seek' })
  const box = await seek.boundingBox()
  if (!box) throw new Error('no seek bar')
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2)
  await expect(page.getByTestId('seek-preview')).toBeVisible()
  await expect(page.getByTestId('seek-preview')).toContainText('0:30')
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2)
  await expect.poll(() => videoTime(page)).toBeGreaterThanOrEqual(29)
})

test('playback recovers when the stream briefly fails to load', async ({ page, context }) => {
  let failures = 0
  // On the context, so requests the service worker makes for /media/ are caught too.
  await context.route('**/media/sample/*/master.m3u8*', (route) => {
    if (failures < 2) {
      failures += 1
      return route.abort('internetdisconnected')
    }
    return route.continue()
  })
  await page.goto(`/watch/${MOVIE}`)
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeAttached({
    timeout: 15_000,
  })
  await playingPast(page, 1)
  expect(failures).toBe(2)
})

test('guests are asked to sign up for titles that are not free to watch', async ({ page }) => {
  await page.goto(`/watch/${MEMBERS_ONLY}`)
  await expect(
    page.getByRole('heading', { name: 'Create a free account to watch Owambe Season' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to Owambe Season' })).toHaveAttribute(
    'href',
    `/title/${MEMBERS_ONLY}`,
  )
  await expect(page.locator('video')).toHaveCount(0)
})

test('the trailer autoplays muted on screen, and waits for Play with reduced motion', async ({
  page,
}) => {
  const trailer = page.getByTestId('trailer-video')
  const isPlaying = () => trailer.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)

  await page.goto(`/title/${MOVIE}`)
  await trailer.scrollIntoViewIfNeeded()
  await expect.poll(isPlaying, { timeout: 10_000 }).toBe(true)
  expect(await trailer.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true)
  await page.getByRole('button', { name: 'Sound on' }).click()
  expect(await trailer.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await trailer.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1500)
  expect(await isPlaying()).toBe(false)
  await page.getByRole('button', { name: 'Play trailer' }).click()
  await expect.poll(isPlaying, { timeout: 10_000 }).toBe(true)
})

test('episodes not out yet are listed as coming and refused with their date (D-079)', async ({
  page,
}) => {
  await page.goto('/title/kano-to-cairo')
  const coming = page.getByRole('listitem').filter({ hasText: /^.*Coming/ })
  await expect(coming).toHaveCount(2)
  await expect(coming.first().getByRole('link')).toHaveCount(0)
  await page.goto('/watch/kano-to-cairo?episode=ttl_0bc97af_s1e6')
  await expect(page.getByRole('heading', { name: 'Not out yet' })).toBeVisible()
  await expect(page.getByRole('alert').locator('time')).toHaveAttribute('datetime', /T19:00:00/)
  await page.getByRole('link', { name: 'See the episodes that are out' }).click()
  await expect(page).toHaveURL(/\/title\/kano-to-cairo/)
})
