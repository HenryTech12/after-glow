import { execFileSync } from 'node:child_process'

import { expect, type Page, test } from './test'

import { LIVE, createTestUser, signInLive } from './live-helpers'

// Watch parties on the real API, its WebSocket gateway and a real LiveKit server (Increment 10,
// D-080, D-081). Each member streams the film through their own playback session; the host
// drives play and seek; the call is a layer beside the film and its loss never stops it.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['camera', 'microphone'],
})

/** The LiveKit dev server's container: restarting it drops every call at once. */
const LIVEKIT_CONTAINER = process.env.E2E_LIVEKIT_CONTAINER ?? 'ag-livekit'

const film = (page: Page) => page.locator('video').first()
const position = (page: Page) => film(page).evaluate((v: HTMLVideoElement) => v.currentTime)
const playing = (page: Page) =>
  film(page).evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2)

/** Browsers may block autoplay without a click (the test arrives by URL): press Play then. */
async function ensurePlaying(page: Page) {
  await expect(async () => {
    if (!(await playing(page))) {
      const play = page.getByRole('button', { name: 'Play', exact: true }).last()
      if (await play.isVisible()) await play.click()
    }
    expect(await playing(page)).toBe(true)
  }).toPass({ timeout: 30_000 })
}

async function startParty(page: Page): Promise<{ url: string; code: string }> {
  await page.goto('/parties')
  await page.getByRole('button', { name: 'Start a party' }).click()
  const dialog = page.getByRole('dialog', { name: 'Start a party' })
  await dialog.getByLabel('What are you watching?').fill('okada')
  await dialog.getByRole('button', { name: 'Okada Kings' }).click()
  await dialog.getByRole('button', { name: 'Start the party' }).click()
  await expect(page).toHaveURL(/\/parties\/[^/?]+$/)
  const url = new URL(page.url()).pathname
  await page.goto('/parties?tab=hosting')
  const code = (await page.getByTestId('party-code').first().textContent())?.trim() ?? ''
  expect(code).toMatch(/^GLOW-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  await page.goto(url)
  return { url, code }
}

test('a whole party: code join, sync, chat, call, drop, mute, hand-over, remove, invite', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.setTimeout(240_000)
  const tag = Date.now().toString(36)
  const hostEmail = `party-host-${tag}@example.com`
  const guestEmail = `party-guest-${tag}@example.com`
  createTestUser(hostEmail, { name: 'Adaeze' })
  createTestUser(guestEmail, { name: 'Bayo' })

  const hostCtx = await browser.newContext({ permissions: ['camera', 'microphone'] })
  const guestCtx = await browser.newContext({ permissions: ['camera', 'microphone'] })
  const host = await hostCtx.newPage()
  const guest = await guestCtx.newPage()

  // Create, and join with the code.
  await signInLive(host, hostEmail, '/parties')
  const { url, code } = await startParty(host)
  await signInLive(guest, guestEmail, '/parties')
  const join = guest.getByRole('form', { name: 'Join with code' })
  await join.getByLabel('Join with code').fill('GLOW-AAAA-AAAA')
  await join.getByRole('button', { name: 'Join' }).click()
  await expect(join.getByRole('alert')).toHaveText('Code not valid or expired.')
  await join.getByLabel('Join with code').fill(code)
  await join.getByRole('button', { name: 'Join' }).click()
  await expect(guest).toHaveURL(new RegExp(`${url}$`))
  await expect(guest.getByText('Adaeze controls playback')).toBeVisible()

  // Synced playback: a party started now plays at once; each member streams their own copy.
  await ensurePlaying(host)
  await ensurePlaying(guest)
  await expect
    .poll(async () => Math.abs((await position(host)) - (await position(guest))), {
      timeout: 15_000,
    })
    .toBeLessThan(1)

  // Drift: most of a second ahead is closed by a speed change, not a jump: back within the dead
  // band (0.3 s of the room) in 5 s. On a slow machine the seek below may stall long enough to
  // close the gap by itself, so the outcome is checked, not the speed change.
  await guest.waitForTimeout(1500)
  await film(guest).evaluate((v: HTMLVideoElement) => {
    const w = window as unknown as { appSeeks: number }
    w.appSeeks = 0
    v.addEventListener('seeked', () => v.addEventListener('seeking', () => w.appSeeks++), {
      once: true,
    })
    v.currentTime += 0.8
  })
  await expect
    .poll(async () => Math.abs((await position(host)) - (await position(guest))), {
      timeout: 5000,
      intervals: [200],
    })
    .toBeLessThan(0.3)
  expect(await guest.evaluate(() => (window as unknown as { appSeeks: number }).appSeeks)).toBe(0)

  // Chat over the gateway.
  await guest.getByLabel('Message').fill(`Wahala dey ${tag.replace(/\d/g, '')}`)
  await guest.getByRole('button', { name: 'Send' }).click()
  await expect(
    host.getByRole('region', { name: 'Party chat' }).getByText(/Wahala dey/),
  ).toBeVisible({ timeout: 10_000 })

  // The call: both join; the guest turns the camera on; the host sees them.
  await host.getByRole('button', { name: 'Join call' }).click()
  const guestPre = guest.getByRole('region', { name: 'Join the call' })
  await guestPre.getByRole('button', { name: 'Mic off' }).click()
  await guestPre.getByRole('button', { name: 'Join call' }).click()
  const guestControls = guest.getByRole('toolbar', { name: 'Call controls' })
  await expect(guestControls).toBeVisible({ timeout: 20_000 })
  await guestControls.getByRole('button', { name: 'Camera' }).click()
  await expect(guest.getByText('Mic and camera on')).toBeVisible({ timeout: 10_000 })
  const hostTiles = host.getByRole('list', { name: 'People in the call' })
  await expect(hostTiles.getByRole('listitem', { name: /^Bayo/ })).toBeVisible({
    timeout: 20_000,
  })
  await expect(hostTiles.locator('video')).not.toHaveCount(0)

  // The host mutes the guest through LiveKit.
  await hostTiles.getByRole('listitem', { name: /^Bayo/ }).hover()
  await hostTiles.getByRole('button', { name: 'Mute Bayo' }).click()
  await expect(guest.getByText('The host muted your mic.', { exact: false })).toBeVisible({
    timeout: 15_000,
  })

  // The call drops (the SFU goes away): both films keep playing, still together.
  execFileSync('docker', ['stop', '-t', '0', LIVEKIT_CONTAINER])
  try {
    await expect(guest.getByText(/Reconnecting the call|The call dropped/).first()).toBeVisible({
      timeout: 30_000,
    })
    const before = await position(guest)
    await guest.waitForTimeout(3000)
    expect(await playing(guest)).toBe(true)
    expect(await playing(host)).toBe(true)
    expect(await position(guest)).toBeGreaterThan(before + 2)
    expect(Math.abs((await position(host)) - (await position(guest)))).toBeLessThan(1)
  } finally {
    execFileSync('docker', ['start', LIVEKIT_CONTAINER])
  }

  // Hand over hosting: the guest now drives playback.
  await host.getByRole('tab', { name: /People/ }).click()
  await host.getByRole('button', { name: 'Make host' }).click()
  await expect(guest.getByRole('button', { name: 'Back 10 seconds' }).first()).toBeAttached({
    timeout: 15_000,
  })
  await expect(host.getByText('Bayo controls playback')).toBeVisible({ timeout: 15_000 })

  // Invite and accept: the people you've partied with can be invited by name.
  await host.goto('/parties')
  await host.getByRole('button', { name: 'Start a party' }).click()
  const dialog = host.getByRole('dialog', { name: 'Start a party' })
  await dialog.getByLabel('What are you watching?').fill('okada')
  await dialog.getByRole('button', { name: 'Okada Kings' }).click()
  await dialog.getByText('Schedule', { exact: true }).click()
  await dialog.getByRole('checkbox', { name: /Bayo/ }).check()
  await dialog.getByRole('button', { name: 'Schedule the party' }).click()
  await expect(host.getByRole('tab', { name: 'Hosting' })).toHaveAttribute('aria-selected', 'true')
  await guest.goto('/parties')
  const invite = guest.getByRole('article', { name: /Okada Kings with Adaeze/ })
  await expect(invite).toBeVisible({ timeout: 10_000 })
  await invite.getByRole('button', { name: 'Accept invite' }).click()
  await guest.goto('/parties?tab=upcoming')
  await expect(guest.getByRole('article', { name: /Okada Kings/ })).toBeVisible()

  // The new host removes the old one, who is sent out of the room.
  await host.goto(url)
  await guest.goto(url)
  await guest.getByRole('tab', { name: /People/ }).click()
  await guest
    .getByRole('list', { name: 'People in the party' })
    .getByRole('button', { name: 'Remove' })
    .click()
  await expect(host).toHaveURL(/\/parties$/, { timeout: 15_000 })

  await hostCtx.close()
  await guestCtx.close()
})
