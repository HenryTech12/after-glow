// Studio → Payouts on the mock: a producer adds a bank account (the bank's name is shown before
// anything is saved, and a password confirms it); an admin reviews a draft before approving it.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { RolesContext } from '@/components/studio/kit'
import { StudioPayouts } from '@/components/studio/StudioPayouts'
import { api } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import type { StudioRole } from '@/lib/api/types'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetPayouts } from '@/mocks/data/payouts'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function as(role: 'creator' | 'admin') {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email: `${role}@example.com`, password: PASSWORD, display_name: 'Ada' })
  const { roles } = await studioApi.previewRole(role)
  return roles as StudioRole[]
}

function show(roles: StudioRole[]) {
  return render(
    <RolesContext.Provider value={roles}>
      <StudioPayouts />
    </RolesContext.Provider>,
  )
}

beforeEach(() => {
  resetAccounts()
  resetStudio()
  resetPayouts()
  localStorage.clear()
})

describe('StudioPayouts', () => {
  it('shows the bank’s name before a producer saves an account', async () => {
    show(await as('creator'))
    const form = await screen.findByRole('form', { name: 'Add bank account' })
    const bank = within(form).getByLabelText('Bank')
    await waitFor(() => expect(bank).not.toBeDisabled())
    fireEvent.change(bank, { target: { value: '058' } })
    fireEvent.change(within(form).getByLabelText(/Account number/), {
      target: { value: '0123456789' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Check account' }))
    expect(await within(form).findByRole('status')).toHaveTextContent(
      /Guaranty Trust Bank account ···· 6789 belongs to/,
    )
    fireEvent.change(within(form).getByLabelText(/Your Afterglow password/), {
      target: { value: PASSWORD },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Save account' }))
    expect(await screen.findByText(/Account saved/)).toBeInTheDocument()
    expect(await screen.findByText(/Guaranty Trust Bank ···· 6789/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change bank account' })).toBeInTheDocument()
    // No admin tools for a producer.
    expect(screen.queryByRole('tablist', { name: 'Payout tools' })).toBeNull()
  })

  it('lets an admin approve a draft only after ticking the review box', async () => {
    show(await as('admin'))
    const form = await screen.findByRole('form', { name: 'Prepare a payout run' })
    fireEvent.click(within(form).getByRole('button', { name: 'Prepare draft' }))
    const run = await screen.findByRole('region', { name: /Payout run/ })
    const approve = await within(run).findByRole('button', { name: /Approve and pay/ })
    expect(approve).toBeDisabled()
    fireEvent.click(within(run).getByRole('checkbox'))
    expect(approve).toBeEnabled()
    fireEvent.click(approve)
    expect(
      await within(run).findByText(/Approved\. Transfers are on their way/),
    ).toBeInTheDocument()
    expect(within(run).getAllByText('Paid').length).toBeGreaterThan(0)
  })
})
