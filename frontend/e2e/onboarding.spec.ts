import { expect, test } from './test'

import { acceptLicence, signIn, signOut, signUp } from './helpers'

// Producer onboarding on the mock (D-101 to D-104): the open call, its review in the Studio,
// the online licence, and an episode's synopsis and still.

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test('a producer applies, an editor approves, and the producer licenses a title', async ({
  page,
}) => {
  test.slow()
  await page.goto('/creators')
  await page.getByRole('link', { name: 'Submit your film' }).first().click()
  await expect(page).toHaveURL(/\/submit$/)
  await expect(page.getByRole('heading', { name: 'Applications are for accounts' })).toBeVisible()

  await signUp(page, { email: 'cee@example.com', name: 'Cee', next: '/submit' })
  await page.goto('/submit')
  const form = page.getByRole('form', { name: 'Submit your film' })
  await form.getByLabel('Full legal name').fill('Cee Okafor')
  await form.getByLabel('Title').fill('Rooftop Radio')
  await form.getByLabel('Main language').selectOption('pcm')
  await form
    .getByLabel('Synopsis')
    .fill('A pirate radio station on a Lagos rooftop plays the city to sleep.')
  await form.getByLabel('Website (optional)').fill('http://not-secure.example')
  await form.getByRole('checkbox', { name: /What I wrote is true/ }).check()
  await form.getByRole('button', { name: 'Send application' }).click()
  await expect(form.getByText('Links must start with https://.')).toBeVisible()
  await form.getByLabel('Website (optional)').fill('https://ceefilms.example')
  await form.getByRole('button', { name: 'Send application' }).click()
  await expect(page.getByRole('status')).toContainText('We’ve got your application')
  await expect(page.getByText('Being read')).toBeVisible()
  await expect(page.getByRole('form', { name: 'Submit your film' })).toHaveCount(0)

  await signOut(page)
  await signUp(page, { email: 'ed@example.com', name: 'Eddie', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Applications' })
    .click()
  await expect(page.getByRole('tab', { name: 'To read (1)' })).toBeVisible()
  const row = page.getByRole('listitem').filter({ hasText: 'Rooftop Radio' })
  await expect(row).toContainText('cee@example.com')
  await expect(row).toContainText('Nigerian Pidgin')
  await row.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByText('Approved Cee Okafor')).toBeVisible()

  await signOut(page)
  await signIn(page, 'cee@example.com', '/notifications')
  await expect(page.getByText('Welcome to the Studio')).toBeVisible()
  await page.goto('/studio/titles')
  await page.getByRole('link', { name: 'New submission' }).click()
  await page.getByRole('dialog', { name: 'New title' }).getByLabel('Title').fill('Rooftop Radio')
  await page.getByRole('button', { name: 'Create draft' }).click()
  await page.getByRole('tab', { name: 'Publish' }).click()
  await expect(page.getByText(/goes to review only with its licence accepted/)).toBeVisible()
  await page.getByRole('button', { name: 'Open the licence' }).click()
  // Licensed music needs its tracks; someone under 18 needs a guardian's consent.
  const lic = page.getByRole('form', { name: 'Accept the licence' })
  await lic.getByRole('radio', { name: /Some is original/ }).check()
  await expect(lic.getByLabel('Track 1 title')).toBeVisible()
  await lic.getByRole('radio', { name: /All the music is original/ }).check()
  await lic.getByRole('checkbox', { name: /under 18/ }).check()
  await expect(lic.getByRole('checkbox', { name: /guardian’s written consent/ })).toBeVisible()
  await lic.getByRole('checkbox', { name: /under 18/ }).uncheck()
  await acceptLicence(page)
  await page.getByRole('button', { name: 'Show the text you accepted' }).click()
  await expect(page.locator('pre').filter({ hasText: 'Work: Rooftop Radio' })).toBeVisible()
  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByRole('button', { name: 'Submit for review' }).click()
  await expect(page.getByText('Sent for review.')).toBeVisible()
})

test('an episode gets a synopsis and a still from an uploaded picture or a frame', async ({
  page,
}) => {
  test.slow()
  await signUp(page, { email: 'stills@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill('Market Days')
  await dialog.getByRole('radio', { name: 'Series' }).check()
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await page.getByRole('button', { name: 'Add episode' }).click()
  await page.getByLabel('Episode 1 title').fill('Opening Stall')
  await page.getByLabel('Episode 1 synopsis').fill('Bisi opens her stall on the first day.')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Episode 1 synopsis')).toHaveValue(
    'Bisi opens her stall on the first day.',
  )
  // A producer's licence is not asked for a title the team made.
  await expect(page.getByRole('tab', { name: 'Licence' })).toHaveCount(0)

  await page.getByRole('tab', { name: 'Artwork' }).click()
  const stills = page.getByRole('region', { name: 'Episode stills' })
  const ep = stills.getByRole('listitem').filter({ hasText: 'Opening Stall' })
  await expect(ep).toContainText('No still')
  await ep.getByRole('button', { name: 'Choose a frame' }).click()
  await expect(ep).toContainText('No frames yet')
  await ep.getByLabel('Upload a still for Opening Stall').setInputFiles({
    name: 'still.png',
    mimeType: 'image/png',
    buffer: PNG,
  })
  await expect(ep.getByRole('img', { name: 'Still for Opening Stall' })).toBeVisible()
  await ep.getByRole('button', { name: 'Remove' }).click()
  await expect(ep).toContainText('No still')

  // A seeded series has processed cuts: pick one of its frames.
  await page.goto('/studio/titles/kano-to-cairo')
  await page.getByRole('tab', { name: 'Artwork' }).click()
  const first = page.getByRole('region', { name: 'Episode stills' }).getByRole('listitem').first()
  await first.getByRole('button', { name: 'Choose a frame' }).click()
  await first.getByRole('button', { name: 'Use frame 2' }).click()
  await expect(first.getByRole('img', { name: /^Still for/ })).toBeVisible()
})
