import { beforeEach, describe, expect, it } from 'vitest'

import { api, ApiError } from '@/lib/api/client'
import { requestsApi } from '@/lib/api/requests'
import { socialApi } from '@/lib/api/social'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { demandKey, resetRequests } from '@/mocks/data/requests'
import { resetSocial } from '@/mocks/data/social'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ApiError)
  return err as ApiError
}

async function signUp(email: string, name: string) {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
}

beforeEach(() => {
  resetAccounts()
  resetSocial()
  resetStudio()
  resetRequests()
  localStorage.clear()
})

describe('film requests (D-092)', () => {
  it('treat one film typed differently as the same film', () => {
    expect(demandKey('The Wedding Party')).toBe('wedding party')
    expect(demandKey('  wedding   PARTY!! ')).toBe('wedding party')
    expect(demandKey('Àjọ̀ Lagos')).toBe('ajo lagos')
    expect(demandKey('A')).toBe('a')
  })

  it('are for accounts, one per film, and point to films already here', async () => {
    expect((await failure(requestsApi.create({ title_text: 'Lagos Nights' }))).status).toBe(401)
    await signUp('ada@example.com', 'Ada')
    const first = await requestsApi.create({ title_text: 'The Lagos Nights', year: 2019 })
    expect(first).toMatchObject({ status: 'open', kind: 'text', title: null })
    expect(first.already_requested).toBeUndefined()
    const again = await requestsApi.create({ title_text: 'lagos nights!' })
    expect(again).toMatchObject({ id: first.id, already_requested: true })
    const link = await failure(requestsApi.create({ title_text: 'see https://example.com' }))
    expect(link.code).toBe('REQUEST_FILTERED')
    const here = await failure(requestsApi.create({ title_text: 'okada kings' }))
    expect(here).toMatchObject({ status: 409, code: 'REQUEST_ALREADY_AVAILABLE' })
    expect(here.details).toMatchObject({ slug: 'okada-kings' })
    expect((await requestsApi.mine()).items.map((r) => r.id)).toEqual([first.id])
    await requestsApi.withdraw(first.id)
    expect((await requestsApi.mine()).items).toEqual([])
  })

  it('show the Studio demand without who asked, and notify each requester on arrival', async () => {
    await signUp('ada@example.com', 'Ada')
    await requestsApi.create({ title_text: 'Okada King', note: 'Saw it in Ibadan' })
    // Viewers and creators can't read demand (moderators read, editors act: API tests).
    expect((await failure(requestsApi.demand({ days: '28' }))).status).toBe(403)
    await studioApi.previewRole('creator')
    expect((await failure(requestsApi.demand({ days: '28' }))).status).toBe(403)
    await studioApi.previewRole('admin')
    const d = await requestsApi.demand({ days: '28' })
    const group = d.groups.find((g) => g.key === 'okada king')!
    expect(group).toMatchObject({ requests: 1, status: 'open', notes: ['Saw it in Ibadan'] })
    expect(group.suggestions[0]?.slug).toBe('okada-kings')
    expect(JSON.stringify(d)).not.toContain('ada@example.com')
    // Sample demand from other viewers is there too, grouped across spellings.
    expect(d.groups.find((g) => g.key === 'market queen')?.requests).toBe(13)
    expect(await requestsApi.link('okada king', group.suggestions[0]!.id)).toEqual({ requests: 1 })
    const mine = (await requestsApi.mine()).items[0]!
    expect(mine).toMatchObject({ status: 'arrived', title: { slug: 'okada-kings' } })
    const bell = await socialApi.notifications()
    expect(bell.items.map((n) => [n.kind, n.href])).toContainEqual([
      'request_arrived',
      '/title/okada-kings',
    ])
    // Declined with a reason the requesters see; reopened again.
    expect((await failure(requestsApi.decline('market queen', ''))).status).toBe(422)
    expect(await requestsApi.decline('market queen', 'No rights yet.')).toEqual({ requests: 13 })
    expect((await requestsApi.demand({ days: 'all', status: 'declined' })).groups).toHaveLength(1)
    expect(await requestsApi.reopen('market queen')).toEqual({ requests: 13 })
    const searched = await requestsApi.demand({ days: 'all', q: 'harb' })
    expect(searched.groups.map((g) => g.key)).toEqual(['harbour lights'])
    expect((await requestsApi.demand({ days: '7' })).days).toBe(7)
  })
})
