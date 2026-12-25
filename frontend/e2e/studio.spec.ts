import path from 'node:path'

import { expect, test } from '@playwright/test'

import { signOut, signUp } from './helpers'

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
  // A title publishes only with a licence record: type, source, proof and owner (D-064).
  await expect(page.getByRole('note')).toContainText('Licence type')
  await page.getByLabel('Licence type').selectOption('owner_permission')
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
