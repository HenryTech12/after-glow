import { expect, test } from '@playwright/test'

import { signUp } from './helpers'

// Film requests on the mock (D-092): ask from an empty search, see it under My requests, and
// the Studio demand page links it to a title, which notifies the requester.

test('request a film from an empty search, then the Studio links it and the viewer hears', async ({
  page,
}) => {
  test.slow()
  await signUp(page, { email: 'asker@example.com', name: 'Ada', next: '/search?q=okada%20king' })
  await page.goto('/search?q=zzzqqq%20film')
  await page.getByRole('link', { name: 'Request this film' }).click()
  await expect(page).toHaveURL(/\/requests\?q=zzzqqq/)
  const form = page.getByRole('form', { name: 'Request a film' })
  await expect(form.getByLabel('Film name')).toHaveValue('zzzqqq film')
  await form.getByLabel('Film name').fill('Okada King')
  await form.getByLabel(/Anything that helps/).fill('Saw it in Ibadan')
  await form.getByRole('button', { name: 'Request this film' }).click()
  await expect(page.getByRole('status')).toContainText('Requested Okada King')
  const list = page.getByRole('list', { name: 'Your requests' })
  await expect(list.getByText('Okada King')).toBeVisible()
  await expect(list.getByText('Asked', { exact: true })).toBeVisible()

  // Asking again for the same film, typed differently, returns the same request.
  await page.getByRole('button', { name: 'Ask for another film' }).click()
  await form.getByLabel('Film name').fill('okada  king!')
  await form.getByRole('button', { name: 'Request this film' }).click()
  await expect(page.getByRole('status')).toContainText('already asked')
  // A film that is already here is pointed to instead.
  await page.getByRole('button', { name: 'Ask for another film' }).click()
  await form.getByLabel('Film name').fill('Okada Kings')
  await form.getByRole('button', { name: 'Request this film' }).click()
  await expect(page.getByRole('link', { name: 'Open Okada Kings' })).toBeVisible()

  // The Studio sees how many and where, and links the film.
  await page.goto('/studio')
  await page.getByRole('button', { name: 'Preview as admin' }).click()
  await page
    .getByRole('navigation', { name: 'Studio' })
    .getByRole('link', { name: 'Requests' })
    .click()
  await expect(page.getByRole('heading', { name: 'Requests', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: 'All time' }).click()
  const group = page.getByRole('listitem', { name: 'Okada King' })
  await expect(group.getByText('“Saw it in Ibadan”')).toBeVisible()
  await expect(group).not.toContainText('asker@example.com')
  await group.getByRole('button', { name: 'Link to a title' }).click()
  await group.getByRole('button', { name: 'Link to Okada Kings' }).first().click()
  await expect(page.getByRole('status')).toContainText('1 request linked')

  // Declining another film needs a reason.
  const queen = page.getByRole('listitem', { name: 'The Market Queen' })
  await queen.getByRole('button', { name: 'Decline' }).click()
  await queen.getByLabel(/Reason/).fill('No rights yet.')
  await queen.getByRole('button', { name: /^Decline \d+ requests$/ }).click()
  await expect(page.getByRole('status')).toContainText('declined')

  // The requester's list and bell show the arrival.
  await page.goto('/requests')
  await expect(list.getByText('Arrived')).toBeVisible()
  await expect(list.getByRole('link', { name: 'Watch Okada Kings' })).toHaveAttribute(
    'href',
    '/title/okada-kings',
  )
  await page.goto('/notifications')
  await expect(page.getByText('Okada Kings is here')).toBeVisible()
})

test('guests are asked to sign in before requesting', async ({ page }) => {
  await page.goto('/requests?q=Lagos%20Rain')
  await expect(page.getByRole('heading', { name: 'Requests are for accounts' })).toBeVisible()
  await expect(page.locator('#main').getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    /next=%2Frequests%3Fq%3DLagos%2520Rain/,
  )
})
