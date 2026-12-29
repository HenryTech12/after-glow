import path from 'node:path'

import { expect, test } from './test'

import { acceptLicence, signOut, signUp } from './helpers'

const VIDEO = path.join(import.meta.dirname, 'fixtures', 'studio-test.webm')

test('viewers without a role are kept out of Studio', async ({ page }) => {
  await signUp(page, { email: 'viewer@example.com', name: 'Vee', next: '/studio' })
  await expect(
    page.getByRole('heading', { name: 'Studio is for staff and creators' }),
  ).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Studio' })).toHaveCount(0)
})

test('admin: create a title, upload, process, set rights and publish', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'admin@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Studio' })
  await expect(nav.getByRole('link', { name: 'Users and roles' })).toBeVisible()

  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill('Harmattan Light')
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name: 'Harmattan Light' })).toBeVisible()

  await page.getByLabel('Synopsis').fill('A lighthouse keeper in the dry season waits for a ship.')
  await page.getByLabel('Intro starts').fill('0:05')
  await page.getByLabel('Intro ends').fill('0:30')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByRole('button', { name: 'Publish now' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'licence' })).toBeVisible()

  await page.getByRole('tab', { name: 'Video' }).click()
  // The file picker opens only after the rights declaration (D-070).
  await expect(page.getByLabel('Video file')).toBeDisabled()
  await page.getByRole('radio', { name: /I own this film/ }).check()
  await page.getByRole('checkbox', { name: /I confirm this/ }).check()
  await page.getByLabel('Video file').setInputFiles(VIDEO)
  const steps = page.getByRole('list', { name: 'Processing steps' })
  await expect(steps).toBeVisible({ timeout: 15_000 })
  await expect(steps.getByRole('listitem').filter({ hasText: 'H.264 ladder' })).toContainText(
    'Done',
    { timeout: 30_000 },
  )

  await page.getByRole('tab', { name: 'Rights' }).click()
  // A title publishes only with a licence record: type, source, proof and owner (D-088).
  await expect(page.getByRole('note')).toContainText('Licence type')
  await page.getByLabel('Licence type').selectOption('direct_non_exclusive')
  await page.getByLabel('Source').fill('Submitted by Harmattan Films Ltd')
  await page
    .getByLabel('Proof of licence')
    .fill('https://example.com/permission/harmattan-light.pdf')
  await page.getByLabel('Rights owner').fill('Harmattan Films Ltd')
  await page.getByRole('checkbox', { name: 'Nigeria' }).check()
  await page.getByRole('checkbox', { name: 'Downloads (PWA, non-DRM)' }).check()
  await page.getByRole('button', { name: 'Save rights' }).click()
  await expect(page.getByText('Rights saved.')).toBeVisible()

  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByRole('button', { name: 'Publish now' }).click()
  await expect(page.getByText('Published.')).toBeVisible()

  await nav.getByRole('link', { name: 'Audit log' }).click()
  await expect(page.getByRole('cell', { name: 'status → published' })).toBeVisible()
  await expect(
    page.getByRole('cell', { name: 'upload completed, processing started' }),
  ).toBeVisible()
})

test('creator submits a film; an admin sends it back with a note', async ({ page }) => {
  await signUp(page, { email: 'creator@example.com', name: 'Cee', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as creator' }).click()
  await expect(page.getByRole('heading', { name: 'Your submissions' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: 'Studio' })
  await expect(nav.getByRole('link', { name: 'Submissions' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Users and roles' })).toHaveCount(0)

  await page.getByRole('link', { name: 'New submission' }).click()
  await page.getByRole('dialog', { name: 'New title' }).getByLabel('Title').fill('Rooftop Radio')
  await page.getByRole('button', { name: 'Create draft' }).click()
  await page.getByRole('tab', { name: 'Rights' }).click()
  await expect(page.getByText('Only editors and admins change rights.')).toBeVisible()
  await page.getByRole('tab', { name: 'Publish' }).click()
  await expect(page.getByRole('button', { name: 'Publish now' })).toHaveCount(0)
  // A producer's title goes to review only with its licence accepted (D-102).
  await page.getByRole('button', { name: 'Submit for review' }).click()
  await expect(page.getByText(/Accept the licence/)).toBeVisible()
  await acceptLicence(page)
  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByRole('button', { name: 'Submit for review' }).click()
  await expect(page.getByText('Sent for review.')).toBeVisible()

  await signOut(page)
  await signUp(page, { email: 'editor@example.com', name: 'Eddie', next: '/studio/titles?status=' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Titles' })
    .click()
  await page.getByLabel('Status').selectOption('in_review')
  await page.getByRole('link', { name: /Rooftop Radio/ }).click()
  await page.getByRole('tab', { name: 'Publish' }).click()
  await page.getByLabel('Note to the creator').fill('Add a synopsis, please.')
  await page.getByRole('button', { name: 'Send back' }).click()
  await expect(page.getByText('Review note: Add a synopsis, please.')).toBeVisible()
})

test('subtitles: an auto draft is reviewed and approved; a creator file is uploaded', async ({
  page,
}) => {
  await signUp(page, { email: 'subs@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await page.goto('/studio/titles/okada-kings')
  await page.getByRole('tab', { name: 'Subtitles' }).click()
  const tracks = page.getByRole('list', { name: 'Subtitle tracks' })
  const english = tracks.getByRole('listitem').filter({ hasText: 'English (auto)' })
  await expect(english).toContainText('Auto draft: not shown to viewers')

  await english.getByRole('button', { name: /Review/ }).click()
  const cues = page.getByRole('list', { name: 'Cues' })
  await expect(cues.getByLabel('Text').first()).toHaveValue(
    'Every film hits harder when you are not alone.',
  )
  await cues.getByLabel('Text').first().fill('Every film hits harder together.')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(
    page.getByText('Draft saved. Viewers do not see it until it is approved.'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Approve for viewers' }).click()
  await expect(page.getByText('Approved. Viewers can now choose these subtitles.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to tracks' }).click()
  await expect(english).toContainText('Reviewed: live')
  await expect(english.getByRole('button', { name: 'Withdraw' })).toBeVisible()

  // Auto drafts are off for Yorùbá (D-076): its track says so and opens the upload form.
  const yorubaAuto = tracks.getByRole('listitem').filter({ hasText: 'Yorùbá (auto)' })
  await expect(yorubaAuto).toContainText('Not transcribed')
  await expect(yorubaAuto).toContainText('Auto subtitles are off for Yorùbá')
  await yorubaAuto.getByRole('button', { name: /Upload subtitles for this language/ }).click()
  const form = page.getByRole('form', { name: 'Upload subtitles' })
  await expect(form.getByLabel('Language code')).toHaveValue('yo')
  await expect(form.getByLabel('File')).toBeFocused()
  await form.getByLabel('File').setInputFiles({
    name: 'okada.yo.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(
      '1\n00:00:01,000 --> 00:00:03,000\nẸ káàbọ̀\n\n2\n00:00:04,000 --> 00:00:06,000\nẸ ṣé\n',
    ),
  })
  await form.getByRole('button', { name: 'Upload subtitles' }).click()
  await expect(
    page.getByText('Yorùbá subtitles uploaded (2 cues). They are live for viewers.'),
  ).toBeVisible()
  await expect(
    tracks.getByRole('listitem').filter({ hasText: 'Yorùbá' }).filter({ hasText: 'Uploaded:' }),
  ).toContainText('Uploaded: live')
  // Once an upload covers the language, the skipped track stops asking for one.
  await expect(yorubaAuto).toContainText('Your uploaded subtitles cover this language.')
  await expect(yorubaAuto.getByRole('button', { name: /Upload subtitles for/ })).toHaveCount(0)
  // A file that is not subtitles is refused with the reason.
  await form.getByLabel('Language code').fill('en')
  await form.getByLabel('File').setInputFiles({
    name: 'notes.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('just some notes'),
  })
  await form.getByRole('button', { name: 'Upload subtitles' }).click()
  await expect(form.getByRole('alert')).toHaveText('No cues were found in that file.')
})

test('series: each episode gets its own video and release (D-079)', async ({ page }) => {
  test.slow()
  await signUp(page, { email: 'series@example.com', name: 'Ada', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page.getByRole('link', { name: 'New title' }).click()
  const dialog = page.getByRole('dialog', { name: 'New title' })
  await dialog.getByLabel('Title').fill('Market Days')
  await dialog.getByRole('radio', { name: 'Series' }).check()
  await dialog.getByRole('button', { name: 'Create draft' }).click()
  await expect(page.getByRole('heading', { name: 'Market Days' })).toBeVisible()

  await page.getByRole('button', { name: 'Add episode' }).click()
  await page.getByLabel('Episode 1 title').fill('Opening Stall')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()

  await page.getByRole('tab', { name: 'Video' }).click()
  const card = page.getByRole('listitem').filter({ hasText: 'S1 E1 · Opening Stall' })
  await expect(card).toContainText('No video yet')
  await expect(card).toContainText('Draft: hidden from viewers')
  // Not releasable before its cut is ready.
  await expect(card.getByRole('option', { name: 'Out now' })).toHaveJSProperty('disabled', true)

  await card.getByRole('button', { name: 'Upload video' }).click()
  await expect(card.getByRole('heading', { name: 'Video for S1 E1' })).toBeVisible()
  await card.getByRole('radio', { name: /I own this film/ }).check()
  await card.getByRole('checkbox', { name: /I confirm this/ }).check()
  await card.getByLabel('Video file').setInputFiles(VIDEO)
  const steps = card.getByRole('list', { name: 'Processing steps' })
  await expect(steps.getByRole('listitem').filter({ hasText: 'H.264 ladder' })).toContainText(
    'Done',
    { timeout: 30_000 },
  )
  await expect(card).toContainText('Video ready')

  await card.getByLabel('Release').selectOption('scheduled')
  await card.getByLabel('Comes out at (your time)').fill('2030-01-04T20:00')
  await card.getByRole('button', { name: 'Save release' }).click()
  await expect(card).toContainText('Comes out')
  await expect(card).toContainText('2030')

  await card.getByLabel('Release').selectOption('published')
  await card.getByRole('button', { name: 'Save release' }).click()
  await expect(card.getByText('Out', { exact: true })).toBeVisible()
})

test('the producer dashboard shows demo figures, labelled, with table views (D-090, D-091)', async ({
  page,
}) => {
  await signUp(page, { email: 'producer@example.com', name: 'Pat', next: '/studio' })
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Dashboard' })
    .click()
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
  await expect(page.getByRole('note')).toContainText('Demo figures.')
  await expect(page.getByText('Earnings (demo)')).toBeVisible()
  await expect(page.getByRole('img', { name: /Views per day/ })).toBeVisible()
  await page.getByRole('button', { name: '7 days' }).click()
  await expect(page.getByRole('button', { name: '7 days', pressed: true })).toBeVisible()
  await page.getByRole('region', { name: 'Views' }).getByText('Show as a table').click()
  await expect(page.getByRole('columnheader', { name: 'Day' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Most-reacted scenes' })).toBeVisible()
  // The audience figures (D-091): completion, retention with its own table, and places.
  await expect(page.getByRole('columnheader', { name: 'Completion' })).toBeVisible()
  const retention = page.getByRole('region', { name: 'Audience retention' })
  await expect(retention.getByRole('img', { name: /Retention for/ })).toBeVisible()
  await retention.getByText('Show as a table').click()
  await expect(retention.getByRole('cell', { name: '95–100%' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Where people watch' })).toContainText('Nigeria')
})
