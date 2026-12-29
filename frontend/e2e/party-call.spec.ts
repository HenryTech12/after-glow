import { expect, type Page, test } from './test'

import { signUp } from './helpers'

// The party call layer (D-081) on the mock API: the other members are simulated, this browser's
// mic and camera are Chromium's fake devices. The film is the stage; the call must never stop it.
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['camera', 'microphone'],
})

async function intoLiveParty(page: Page, email: string) {
  await signUp(page, { email, name: 'Ada', next: '/parties?tab=live' })
  await page
    .getByRole('article', { name: /Danfo Diaries with Tunde/ })
    .getByRole('link', { name: 'Join' })
    .click()
  await expect(page).toHaveURL(/\/parties\/pty_/)
  await expect(page.getByRole('region', { name: 'Join the call' })).toBeVisible()
}

const film = (page: Page) => page.locator('video').first()

test('mic and camera start off, turn on from the preview, and show a live indicator', async ({
  page,
}) => {
  await intoLiveParty(page, 'call1@example.com')
  const prejoin = page.getByRole('region', { name: 'Join the call' })
  await expect(prejoin.getByRole('button', { name: 'Mic off' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(prejoin.getByRole('button', { name: 'Camera off' })).toBeVisible()
  // Nothing is live until the person turns it on.
  await expect(page.getByRole('status').filter({ hasText: /Mic on|Camera on/ })).toHaveCount(0)

  await prejoin.getByRole('button', { name: 'Camera off' }).click()
  await expect(prejoin.getByLabel('Your camera preview')).toBeVisible()
  await prejoin.getByRole('button', { name: 'Join call' }).click()

  const controls = page.getByRole('toolbar', { name: 'Call controls' })
  await expect(controls).toBeVisible()
  await expect(page.getByText('Camera on', { exact: true })).toBeVisible()
  await expect(page.getByText(/Headphones work best/)).toBeVisible()
  const tiles = page.getByRole('list', { name: 'People in the call' })
  await expect(tiles.getByRole('listitem', { name: /^You/ })).toBeVisible()
  await expect(tiles.getByRole('listitem')).toHaveCount(4)

  await controls.getByRole('button', { name: 'Unmute' }).click()
  await expect(page.getByText('Mic and camera on')).toBeVisible()
  await controls.getByRole('button', { name: 'Mute' }).click()
  await controls.getByRole('button', { name: 'Stop camera' }).click()
  await expect(page.getByRole('status').filter({ hasText: /Mic on|Camera on/ })).toHaveCount(0)

  // Pin a tile, then float the tiles over the film, then hide them.
  await tiles.getByRole('button', { name: /^Pin / }).first().click()
  await expect(tiles.getByRole('button', { name: /^Unpin / })).toHaveCount(1)
  await controls.getByRole('button', { name: /Tiles: beside the film/ }).click()
  await expect(page.getByRole('list', { name: 'People in the call' })).toBeVisible()
  await controls.getByRole('button', { name: /Tiles: floating over the film/ }).click()
  await expect(page.getByRole('list', { name: 'People in the call' })).toHaveCount(0)

  await controls.getByRole('button', { name: 'Leave call' }).click()
  await expect(page.getByRole('region', { name: 'Join the call' })).toBeVisible()
})

test('push to talk holds the mic open only while pressed', async ({ page, isMobile }) => {
  test.skip(isMobile, 'The space bar is a keyboard shortcut; the button is covered on desktop too')
  await intoLiveParty(page, 'call2@example.com')
  await page.getByRole('button', { name: 'Join call' }).click()
  const talk = page.getByRole('button', { name: 'Hold to talk' })
  await talk.hover()
  await page.mouse.down()
  await expect(page.getByRole('button', { name: 'Talking…' })).toBeVisible()
  await expect(page.getByText('Mic on', { exact: true })).toBeVisible()
  await page.mouse.up()
  await expect(page.getByText('Mic on', { exact: true })).toHaveCount(0)

  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.down('Space')
  await expect(page.getByText('Mic on', { exact: true })).toBeVisible()
  await page.keyboard.up('Space')
  await expect(page.getByText('Mic on', { exact: true })).toHaveCount(0)
})

test('the film keeps playing in sync when the call drops', async ({ page }) => {
  await intoLiveParty(page, 'call3@example.com')
  await page.getByRole('button', { name: 'Join call' }).click()
  await expect(page.getByRole('toolbar', { name: 'Call controls' })).toBeVisible()
  await expect
    .poll(() => film(page).evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), {
      timeout: 15_000,
    })
    .toBe(true)
  const before = await film(page).evaluate((v: HTMLVideoElement) => v.currentTime)

  await page.evaluate(() =>
    (window as unknown as { __afterglowCall: { drop(): void } }).__afterglowCall.drop(),
  )
  await expect(page.getByText('The call dropped. The film keeps playing.')).toBeVisible()
  await page.waitForTimeout(1500)
  const after = await film(page).evaluate((v: HTMLVideoElement) => ({
    t: v.currentTime,
    paused: v.paused,
    volume: v.volume,
  }))
  expect(after.paused).toBe(false)
  expect(after.t).toBeGreaterThan(before + 0.5)
  // Ducking let go of the film's volume with the call.
  expect(after.volume).toBe(1)
  // The person can rejoin from the same panel.
  await expect(page.getByRole('button', { name: 'Join call' })).toBeVisible()
})

test('Data Saver keeps the call to voice only', async ({ page }) => {
  await intoLiveParty(page, 'call4@example.com')
  await page.goto('/settings')
  await page.getByRole('radio', { name: /Data Saver/ }).check()
  await page.goBack()
  const prejoin = page.getByRole('region', { name: 'Join the call' })
  await expect(prejoin.getByText('Data Saver is on: voice only.')).toBeVisible()
  await expect(prejoin.getByRole('button', { name: /Camera/ })).toHaveCount(0)
  await prejoin.getByRole('button', { name: 'Join call' }).click()
  const controls = page.getByRole('toolbar', { name: 'Call controls' })
  await expect(controls.getByRole('button', { name: /Camera/ })).toHaveCount(0)
  await expect(page.locator('[aria-label="People in the call"] video')).toHaveCount(0)
})

test('drift is corrected with a small speed change, and only a large drift seeks', async ({
  page,
}) => {
  await intoLiveParty(page, 'call5@example.com')
  await expect
    .poll(() => film(page).evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), {
      timeout: 15_000,
    })
    .toBe(true)
  // Wait until this member has settled on the room's position (normal speed).
  await expect
    .poll(() => film(page).evaluate((v: HTMLVideoElement) => v.playbackRate), { timeout: 10_000 })
    .toBe(1)

  // Most of a second ahead (under HARD_SEEK_SEC, D-106): the film slows a little to let the
  // room catch up, with no jump.
  const start = await film(page).evaluate((v: HTMLVideoElement) => {
    v.currentTime += 0.8
    return v.currentTime
  })
  await expect
    .poll(() => film(page).evaluate((v: HTMLVideoElement) => v.playbackRate), { timeout: 5000 })
    .toBeLessThan(1)
  const rate = await film(page).evaluate((v: HTMLVideoElement) => v.playbackRate)
  // At most a 25 % slow-down (MAX_NUDGE).
  expect(rate).toBeGreaterThanOrEqual(0.75)
  const later = await film(page).evaluate((v: HTMLVideoElement) => v.currentTime)
  expect(later).toBeGreaterThan(start - 0.2)

  // Twenty seconds ahead is too far to nudge: it seeks straight back to the room.
  await film(page).evaluate((v: HTMLVideoElement) => {
    v.currentTime += 20
  })
  await expect
    .poll(() => film(page).evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5000 })
    .toBeLessThan(later + 6)
})
