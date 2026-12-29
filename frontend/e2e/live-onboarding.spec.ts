import { deflateSync } from 'node:zlib'

import { expect, test } from './test'

import { LIVE, createTestUser, newTotpSecret, signInLive, signInStudio } from './live-helpers'

// Producer onboarding on the real API (D-101 to D-104): a viewer answers the open call, an
// editor approves it, and the new creator accepts the placeholder licence, sends a series for
// review and gives an episode a synopsis and a still, which the sandbox converts and the media
// edge serves.
test.skip(!LIVE, 'needs the live API (E2E_LIVE_API)')

/** A plain 1280×720 PNG (red to gold), large enough for a still (≥ 640×360). */
function png(width = 1280, height = 720): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // RGB
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x++) {
      const t = x / width
      row[1 + x * 3] = 181 + Math.round(31 * t)
      row[2 + x * 3] = 18 + Math.round(157 * t)
      row[3 + x * 3] = 36 + Math.round(81 * t)
    }
    rows.push(row)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

test('apply, approval, the licence, review, and an episode still', async ({
  page,
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'one run is enough: the server is shared')
  test.slow()
  const stamp = Date.now().toString(36)
  const producer = `producer-${stamp}@example.com`
  const film = `Market Days ${stamp}`
  createTestUser(producer, { name: 'Cee' })
  await signInLive(page, producer, '/submit')
  const form = page.getByRole('form', { name: 'Submit your film' })
  await form.getByLabel('Full legal name').fill('Cee Okafor')
  await form.getByLabel('Title').fill(film)
  await form.getByLabel('Film or series').selectOption('series')
  await form
    .getByLabel('Synopsis')
    .fill('Bisi keeps her late mother’s market stall open against every odd.')
  await form.getByRole('checkbox', { name: /What I wrote is true/ }).check()
  await form.getByRole('button', { name: 'Send application' }).click()
  await expect(page.getByText('Being read')).toBeVisible()

  const editor = `editor-${stamp}@example.com`
  const secret = newTotpSecret()
  createTestUser(editor, { name: 'Eddie', roles: ['editor'], totpSecret: secret })
  const studio = await browser.newPage()
  await signInStudio(studio, editor, secret)
  await studio
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Applications' })
    .click()
  const row = studio.getByRole('listitem').filter({ hasText: film })
  await expect(row).toContainText(producer)
  await row.getByRole('button', { name: 'Approve' }).click()
  await expect(studio.getByText('Approved Cee Okafor')).toBeVisible()
  await studio.close()

  // The producer is now a creator: no two-step check is needed for that role.
  await page.goto('/notifications')
  await expect(page.getByText('Welcome to the Studio')).toBeVisible()
  await page.goto('/studio/titles')
  await page.getByRole('link', { name: 'New submission' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill(film)
  await dialog.getByRole('radio', { name: 'Series' }).check()
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name: film })).toBeVisible()
  await page.getByRole('button', { name: 'Add episode' }).click()
  await page.getByLabel('Episode 1 title').fill('Opening Stall')
  await page.getByLabel('Episode 1 synopsis').fill('Bisi opens the stall on the first day.')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  // Review needs the licence.
  await page.getByRole('tab', { name: 'Publish' }).click()
  await expect(page.getByText(/goes to review only with its licence accepted/)).toBeVisible()
  await page.getByRole('button', { name: 'Open the licence' }).click()
  await expect(page.getByRole('note')).toContainText("to be replaced by the lawyer's version")
  await expect(page.getByRole('region', { name: 'Revenue share' })).toContainText(
    '60% of the net revenue attributed to this title',
  )
  const lic = page.getByRole('form', { name: 'Accept the licence' })
  await lic.getByRole('textbox', { name: /^Licensor/ }).fill('Cee Films Ltd')
  await lic.getByLabel('Your full name').fill('Cee Okafor')
  await lic.getByLabel('Your role').fill('Producer')
  await lic.getByRole('radio', { name: 'Only these countries' }).check()
  await lic.getByRole('listbox', { name: /^Countries/ }).selectOption(['NG', 'GH'])
  await lic.getByRole('radio', { name: /Some is original/ }).check()
  await lic.getByLabel('Track 1 title').fill('Eko Nights')
  await lic.getByLabel('Rights holder').fill('Ade Beats')
  await lic.getByRole('checkbox', { name: /music is cleared/ }).check()
  await lic.getByRole('checkbox', { name: /agreed in writing/ }).check()
  await lic.getByRole('checkbox', { name: /I am the licensor/ }).check()
  await lic.getByRole('button', { name: 'Accept the licence' }).click()
  await expect(page.getByText(/Accepted on/)).toBeVisible()
  await expect(page.getByText(/SHA-256 [0-9a-f]{64}/)).toBeVisible()
  await page.getByRole('button', { name: 'Show the text you accepted' }).click()
  const text = page.locator('pre').filter({ hasText: `Work: ${film}` })
  await expect(text).toContainText('PLACEHOLDER TEXT')
  await expect(text).toContainText('Territory: GH, NG')
  await expect(text).toContainText('“Eko Nights” (Ade Beats)')
  await expect(text).toContainText('Revenue share: 60% of the net revenue attributed to the Work')
  await expect(text).toContainText(/Effective date: \d{4}-\d{2}-\d{2}/)

  // An uploaded still goes straight to storage, is converted, and is served by the media edge.
  await page.getByRole('tab', { name: 'Artwork' }).click()
  const ep = page
    .getByRole('region', { name: 'Episode stills' })
    .getByRole('listitem')
    .filter({ hasText: 'Opening Stall' })
  await ep.getByLabel('Upload a still for Opening Stall').setInputFiles({
    name: 'still.png',
    mimeType: 'image/png',
    buffer: png(),
  })
  const still = ep.getByRole('img', { name: 'Still for Opening Stall' })
  await expect(still).toBeVisible({ timeout: 60_000 })
  await expect(still).toHaveAttribute('src', /\/a\/art\/.+-640\.webp$/)
  await expect
    .poll(() => still.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 })
    .toBeGreaterThan(0)

  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByRole('button', { name: 'Submit for review' }).click()
  await expect(page.getByText('Sent for review.')).toBeVisible()
})
