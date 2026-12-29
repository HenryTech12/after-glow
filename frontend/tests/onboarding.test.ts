import { beforeEach, describe, expect, it } from 'vitest'

import { api, ApiError, apiRequest, send } from '@/lib/api/client'
import { onboardingApi } from '@/lib/api/onboarding'
import { socialApi } from '@/lib/api/social'
import { studioApi } from '@/lib/api/studio'
import type { ProducerApplicationIn, StillUpload } from '@/lib/api/types'
import { countries, countryName } from '@/lib/countries'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetSocial } from '@/mocks/data/social'
import { resetStudio } from '@/mocks/data/studio'

import { signUpAndVerify } from './utils/accounts'
import { acceptLicence } from './utils/licence'

const PASSWORD = 'films4ever'

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ApiError)
  return err as ApiError
}

async function signUp(email: string, name = 'Ada') {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
}

async function signIn(email: string) {
  await api.logout().catch(() => undefined)
  await api.login({ email, password: PASSWORD })
}

const APPLICATION: ProducerApplicationIn = {
  legal_name: 'Cee Okafor',
  company: 'Cee Films Ltd',
  applicant_role: 'producer',
  country: 'NG',
  phone: '+234 803 000 0000',
  website: 'https://ceefilms.example',
  film_title: 'Rooftop Radio',
  film_kind: 'movie',
  film_year: 2025,
  film_language: 'pcm',
  synopsis: 'A pirate radio station on a Lagos rooftop plays the city to sleep.',
  screener_url: '',
  rights_statement: 'own_all',
  note: '',
  confirmed: true,
}

beforeEach(() => {
  resetAccounts()
  resetSocial()
  resetStudio()
  localStorage.clear()
})

describe('the open call (D-101)', () => {
  it('takes one application at a time from an account, checked like the API', async () => {
    expect((await failure(onboardingApi.apply(APPLICATION))).status).toBe(401)
    await signUp('cee@example.com', 'Cee')
    expect(await onboardingApi.mine()).toEqual({
      application: null,
      is_creator: false,
      can_apply: true,
    })
    expect((await failure(onboardingApi.apply({ ...APPLICATION, confirmed: false }))).code).toBe(
      'VALIDATION_ERROR',
    )
    expect(
      (await failure(onboardingApi.apply({ ...APPLICATION, website: 'http://x.example' }))).code,
    ).toBe('VALIDATION_ERROR')
    expect(
      (await failure(onboardingApi.apply({ ...APPLICATION, synopsis: 'Too short' }))).code,
    ).toBe('VALIDATION_ERROR')
    const a = await onboardingApi.apply(APPLICATION)
    expect(a).toMatchObject({ status: 'pending', film_title: 'Rooftop Radio', decline_reason: '' })
    expect(JSON.stringify(a)).not.toContain('cee@example.com')
    expect((await failure(onboardingApi.apply(APPLICATION))).code).toBe('APPLICATION_PENDING')
    expect((await onboardingApi.mine()).can_apply).toBe(false)
    await onboardingApi.withdraw(a.id)
    expect(await onboardingApi.mine()).toMatchObject({
      application: { status: 'withdrawn' },
      can_apply: true,
    })
    expect((await failure(onboardingApi.withdraw(a.id))).code).toBe('STATUS_CONFLICT')
  })

  it('is read by editors, who approve (the account becomes a creator) or decline', async () => {
    await signUp('cee@example.com', 'Cee')
    const a = await onboardingApi.apply(APPLICATION)
    expect((await failure(onboardingApi.queue())).status).toBe(403)
    await signUp('ed@example.com', 'Eddie')
    await studioApi.previewRole('creator')
    expect((await failure(onboardingApi.queue())).code).toBe('STUDIO_FORBIDDEN')
    await signUp('admin@example.com', 'Ade')
    await studioApi.previewRole('admin')
    const queue = await onboardingApi.queue()
    expect(queue.pending).toBe(1)
    expect(queue.items[0]).toMatchObject({
      id: a.id,
      account_email: 'cee@example.com',
      account_name: 'Cee',
      earlier: 0,
    })
    expect((await failure(onboardingApi.decline(a.id, ''))).code).toBe('VALIDATION_ERROR')
    expect(await onboardingApi.approve(a.id)).toMatchObject({ status: 'approved' })
    expect((await failure(onboardingApi.approve(a.id))).code).toBe('STATUS_CONFLICT')
    expect((await onboardingApi.queue('approved')).items.map((x) => x.id)).toEqual([a.id])

    await signIn('cee@example.com')
    expect(await onboardingApi.mine()).toMatchObject({ is_creator: true, can_apply: false })
    expect((await studioApi.me()).roles).toContain('creator')
    expect((await failure(onboardingApi.apply(APPLICATION))).code).toBe('ALREADY_CREATOR')
    const bell = await socialApi.notifications()
    expect(bell.items.map((n) => [n.kind, n.href])).toContainEqual([
      'producer_approved',
      '/studio/titles',
    ])
  })

  it('tells a declined applicant why, and lets them apply again', async () => {
    await signUp('cee@example.com', 'Cee')
    const a = await onboardingApi.apply(APPLICATION)
    await signUp('admin@example.com', 'Ade')
    await studioApi.previewRole('admin')
    await onboardingApi.decline(a.id, 'We need a screener link.')
    await signIn('cee@example.com')
    expect((await onboardingApi.mine()).application).toMatchObject({
      status: 'declined',
      decline_reason: 'We need a screener link.',
    })
    const bell = await socialApi.notifications()
    const n = bell.items.find((x) => x.kind === 'producer_declined')
    expect(n?.body).toContain('We need a screener link.')
    const again = await onboardingApi.apply({
      ...APPLICATION,
      screener_url: 'https://vimeo.example/rooftop',
    })
    await signIn('admin@example.com')
    expect((await onboardingApi.queue()).items[0]).toMatchObject({ id: again.id, earlier: 1 })
  })
})

describe('the online licence (D-102, D-103)', () => {
  async function creatorTitle() {
    await signUp('cee@example.com', 'Cee')
    await studioApi.previewRole('creator')
    return studioApi.create({ title: 'Rooftop Radio', kind: 'movie' })
  }

  it('is the marked placeholder, needed only for producers’ own titles', async () => {
    const agreement = await onboardingApi.agreement()
    expect(agreement.placeholder).toBe(true)
    expect(agreement.notice).toContain("to be replaced by the lawyer's version")
    expect(agreement.body).toContain('non-exclusive licence')
    const t = await creatorTitle()
    expect(t.agreement).toBe('none')
    expect(await onboardingApi.titleAgreement(t.id)).toMatchObject({
      status: 'none',
      required: true,
      acceptance: null,
    })
    await signUp('admin@example.com', 'Ade')
    await studioApi.previewRole('admin')
    const own = await studioApi.create({ title: 'Team Title', kind: 'movie' })
    expect((await onboardingApi.titleAgreement(own.id)).required).toBe(false)
    // Only the producer who submitted the title accepts it.
    expect((await failure(acceptLicence(t.id))).code).toBe('STUDIO_FORBIDDEN')
  })

  it('checks the music, cast and authority declarations', async () => {
    const t = await creatorTitle()
    const code = async (change: Parameters<typeof acceptLicence>[1]) =>
      (await failure(acceptLicence(t.id, change))).message
    expect(await code({ agreement_version: 'old' })).toMatch(/changed/)
    expect(await code({ music_basis: 'licensed' })).toMatch(/licensed track/)
    expect(await code({ music_confirmed: false })).toMatch(/music/)
    expect(await code({ cast_consent: false })).toMatch(/agreed in writing/)
    expect(await code({ minors: true })).toMatch(/guardian/)
    expect(await code({ authorised: false })).toMatch(/authorised/)
    expect(await code({ territory_mode: 'countries', territories: [] })).toMatch(/country/)
    const accepted = await acceptLicence(t.id, {
      territory_mode: 'countries',
      territories: ['GH', 'NG'],
      music_basis: 'mixed',
      music_tracks: [{ title: 'Eko Nights', rights_holder: 'Ade Beats', licence: 'AB-12' }],
      minors: true,
      guardian_consent: true,
    })
    expect(accepted.status).toBe('current')
    const a = accepted.acceptance!
    expect(a.text.startsWith('PLACEHOLDER TEXT')).toBe(true)
    expect(a.text).toContain('- Territory: GH, NG')
    expect(a.text).toContain('Eko Nights (Ade Beats)')
    expect(a.text_sha256).toMatch(/^[0-9a-f]{64}$/)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(a.text))
    expect([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')).toBe(
      a.text_sha256,
    )
    // The licence record follows the acceptance: allowed only in the chosen countries.
    const after = await studioApi.title(t.id)
    expect(after.agreement).toBe('current')
    expect(after.rights).toMatchObject({
      licence_type: 'direct_non_exclusive',
      owner: 'Cee Films Ltd',
      territory_mode: 'allow',
      territories: ['GH', 'NG'],
      clips: true,
      downloads: false,
    })
    // A new acceptance replaces the old one; worldwide is an empty deny list.
    await acceptLicence(t.id)
    expect((await studioApi.title(t.id)).rights).toMatchObject({
      territory_mode: 'deny',
      territories: [],
    })
    expect((await studioApi.status(t.id, { status: 'in_review' })).status).toBe('in_review')
  })

  it('records the revenue share editors set, which the producer accepts (D-105)', async () => {
    const t = await creatorTitle()
    const offered = await onboardingApi.titleAgreement(t.id)
    expect(offered.agreement.version).toBe('placeholder-2026-12b')
    expect(offered.terms).toEqual({
      share_pct: 60,
      effective_from: null,
      default: true,
      can_edit: false,
    })
    expect(
      (await failure(onboardingApi.setTerms(t.id, { share_pct: 70, effective_from: null }))).code,
    ).toBe('STUDIO_FORBIDDEN')
    // An editor sets the terms while the title is not out.
    await signUp('ed@example.com', 'Ed')
    await studioApi.previewRole('admin')
    expect(
      (await failure(onboardingApi.setTerms(t.id, { share_pct: 62.555, effective_from: null })))
        .status,
    ).toBe(422)
    const set = await onboardingApi.setTerms(t.id, {
      share_pct: 62.5,
      effective_from: '2099-01-01',
    })
    expect(set.terms).toEqual({
      share_pct: 62.5,
      effective_from: '2099-01-01',
      default: false,
      can_edit: true,
    })
    // The producer must send back what they were shown.
    await signIn('cee@example.com')
    await studioApi.previewRole('creator')
    const stale = await failure(
      acceptLicence(t.id, { revenue_share_pct: 60, effective_from: null }),
    )
    expect(stale.code).toBe('AGREEMENT_CHANGED')
    const accepted = await acceptLicence(t.id)
    expect(accepted.acceptance).toMatchObject({
      revenue_share_pct: 62.5,
      revenue_effective_from: '2099-01-01',
    })
    expect(accepted.acceptance!.text).toContain(
      '- Revenue share: 62.5% of the net revenue attributed to the Work',
    )
    expect(accepted.acceptance!.text).toContain('- Effective date: 2099-01-01')
    // New terms after the acceptance mean the producer accepts again before review.
    await signIn('ed@example.com')
    await studioApi.previewRole('admin')
    await onboardingApi.setTerms(t.id, { share_pct: 55, effective_from: null })
    await signIn('cee@example.com')
    await studioApi.previewRole('creator')
    expect((await studioApi.title(t.id)).agreement).toBe('outdated')
    expect((await failure(studioApi.status(t.id, { status: 'in_review' }))).message).toMatch(
      /revenue terms/,
    )
    await acceptLicence(t.id)
    expect((await studioApi.status(t.id, { status: 'in_review' })).status).toBe('in_review')
  })
})

describe('episode synopsis and stills (D-104)', () => {
  async function series() {
    await signUp('cee@example.com', 'Cee')
    await studioApi.previewRole('admin')
    const s = await studioApi.create({ title: 'Kitchen Wars', kind: 'series' })
    const t = await studioApi.update(s.id, {
      seasons: [
        {
          number: 1,
          episodes: [
            { id: 'n1', number: 1, title: 'Pilot', runtime_min: 30, synopsis: '  A new cook.  ' },
          ],
        },
      ],
    })
    return { t, ep: t.seasons[0]!.episodes[0]! }
  }

  it('keeps an episode’s synopsis when an edit leaves it out', async () => {
    const { t, ep } = await series()
    expect(ep.synopsis).toBe('A new cook.')
    expect(ep.still).toMatchObject({ status: 'none', src: null })
    const kept = await studioApi.update(t.id, {
      seasons: [
        { number: 1, episodes: [{ id: ep.id, number: 1, title: 'Pilot', runtime_min: 31 }] },
      ],
    })
    expect(kept.seasons[0]!.episodes[0]).toMatchObject({ synopsis: 'A new cook.', runtime_min: 31 })
  })

  it('uploads a picture straight to storage, checked against its signed checksum', async () => {
    const { t, ep } = await series()
    // No processed video yet: no frames to choose from.
    expect((await onboardingApi.frames(t.id, ep.id)).items).toEqual([])
    expect(
      (await failure(onboardingApi.setStill(t.id, ep.id, { source: 'frame', frame: 1 }))).code,
    ).toBe('STILL_NO_FRAME')
    const big = new File([new Uint8Array(11 * 1024 * 1024)], 'big.jpg', { type: 'image/jpeg' })
    expect((await failure(onboardingApi.uploadStill(t.id, ep.id, big))).code).toBe(
      'STILL_TOO_LARGE',
    )
    const gif = new File([new Uint8Array(10)], 'a.gif', { type: 'image/gif' })
    expect((await failure(onboardingApi.uploadStill(t.id, ep.id, gif))).code).toBe(
      'VALIDATION_ERROR',
    )
    // Bytes that are not the ones signed for are refused by the bucket.
    const signed = await apiRequest<StillUpload>(
      `/studio/titles/${t.id}/episodes/${ep.id}/still/upload`,
      {
        method: 'POST',
        body: { content_type: 'image/png', size: 3, sha256: `${'A'.repeat(43)}=` },
      },
    )
    const put = await send(
      new Request(new URL(signed.url, 'http://localhost'), {
        method: 'PUT',
        body: new Uint8Array([1, 2, 3]),
        headers: signed.headers,
      }),
    )
    expect(put.status).toBe(400)
    expect(
      (await failure(onboardingApi.setStill(t.id, ep.id, { source: 'upload', key: signed.key })))
        .code,
    ).toBe('STILL_NOT_UPLOADED')
    const pic = new File([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], 'still.jpg', {
      type: 'image/jpeg',
    })
    const still = await onboardingApi.uploadStill(t.id, ep.id, pic)
    expect(still).toMatchObject({ status: 'ready', source: 'upload' })
    expect(still.src).toMatch(/^data:image\/svg\+xml,/)
    expect((await studioApi.title(t.id)).seasons[0]!.episodes[0]!.still?.status).toBe('ready')
    await onboardingApi.removeStill(t.id, ep.id)
    expect((await studioApi.title(t.id)).seasons[0]!.episodes[0]!.still?.status).toBe('none')
  })

  it('lists the cut’s three poster frames once its video is ready', async () => {
    await signUp('cee@example.com', 'Cee')
    await studioApi.previewRole('admin')
    const full = await studioApi.title('kano-to-cairo')
    const ep = full.seasons[0]!.episodes[0]!
    const frames = await onboardingApi.frames(full.id, ep.id)
    expect(frames.items.map((f) => f.index)).toEqual([1, 2, 3])
    const still = await onboardingApi.setStill(full.id, ep.id, { source: 'frame', frame: 2 })
    expect(still).toMatchObject({ status: 'ready', source: 'frame' })
  })
})

describe('countries', () => {
  it('lists every ISO country once, Nigeria first, with names', () => {
    const list = countries()
    expect(list).toHaveLength(249)
    expect(list[0]).toEqual({ code: 'NG', name: 'Nigeria' })
    expect(new Set(list.map((c) => c.code)).size).toBe(249)
    expect(countryName('GH')).toBe('Ghana')
  })
})
