import { beforeEach, describe, expect, it } from 'vitest'

import { api } from '@/lib/api/client'
import type { Library, ProgressRecord } from '@/lib/api/types'
import { nextStep, safeNext } from '@/lib/auth/redirect'
import { SESSION_HINT_KEY, applySessionHint, writeSessionHint } from '@/lib/session-hint'
import { allowedFor, mergeLibraries, outboxFor, resetAccounts } from '@/mocks/data/accounts'
import { findTitle } from '@/mocks/data/catalogue'
import { playbackSession } from '@/mocks/data/playback'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function signUp(email = 'ada@example.com', name = 'Ada') {
  return signUpAndVerify({ email, password: PASSWORD, display_name: name })
}

/** Fails `n` sign-ins, waiting out each slowdown as if its seconds had passed. */
async function fail(n: number, challenge?: string) {
  const { vi } = await import('vitest')
  const statuses: number[] = []
  for (let i = 0; i < n; i++) {
    const err = await api
      .login({ email: 'ada@example.com', password: 'bad-pass-1', challenge })
      .catch((e: { status: number }) => e)
    statuses.push((err as { status: number }).status)
    vi.setSystemTime(Date.now() + 31_000)
  }
  return statuses
}

async function expectCode(p: Promise<unknown>, code: string, status?: number) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject(status ? { code, status } : { code })
}

function record(
  titleId: string,
  updatedAt: string,
  position: number,
  episodes = {},
): ProgressRecord {
  return {
    title_id: titleId,
    slug: titleId,
    kind: 'movie',
    episode: null,
    next_episode: null,
    position_sec: position,
    duration_sec: 60,
    finished: false,
    updated_at: updatedAt,
    episodes,
  }
}

beforeEach(() => {
  resetAccounts()
  localStorage.clear()
})

describe('sign-up and sign-in', () => {
  it('answers "check your email" and makes the account only when the link is opened', async () => {
    const accepted = await api.signup({
      email: 'ADA@example.com ',
      password: PASSWORD,
      display_name: 'Ada',
      next: '/parties',
    })
    expect(accepted).toEqual({ status: 'check_email', email: 'ada@example.com' })
    expect((await api.session()).user).toBeNull()
    const mail = outboxFor('ada@example.com')
    expect(mail).toHaveLength(1)
    expect(mail[0]?.link).toMatch(/^\/verify\?token=[0-9a-f]{48}&next=\/parties$/)
    const token = new URL(mail[0]?.link ?? '/', 'http://x').searchParams.get('token') ?? ''
    const info = await api.verifyEmail(token)
    expect(info.user).toMatchObject({ email: 'ada@example.com', email_verified: true })
    expect(info.profile).toMatchObject({ name: 'Ada', onboarded: false, kids: false })
    expect(info.profiles_count).toBe(1)
    expect(nextStep(info, '/home')).toBe('/onboarding')
    await expectCode(api.verifyEmail(token), 'TOKEN_INVALID', 400)
  })

  it('answers a taken email the same way and emails its owner instead (no enumeration)', async () => {
    await signUp()
    await api.logout()
    const taken = await api.signup({
      email: 'Ada@Example.com',
      password: PASSWORD,
      display_name: 'X',
    })
    const fresh = await api.signup({
      email: 'new@example.com',
      password: PASSWORD,
      display_name: 'N',
    })
    expect(taken).toEqual({ status: 'check_email', email: 'ada@example.com' })
    expect(fresh).toEqual({ status: 'check_email', email: 'new@example.com' })
    expect(outboxFor('ada@example.com')[0]).toMatchObject({
      subject: 'About signing up for Afterglow',
      link: '/login',
    })
    expect((await api.session()).user).toBeNull()
  })

  it('rejects weak passwords and bad emails', async () => {
    const weak = await api
      .signup({ email: 'x@example.com', password: 'short', display_name: 'X' })
      .catch((e) => e)
    expect(weak).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' })
    expect(weak.fieldErrors()).toMatchObject({ password: 'Use at least 8 characters.' })
    await expectCode(
      api.signup({ email: 'nope', password: PASSWORD, display_name: 'X' }),
      'VALIDATION_ERROR',
      422,
    )
  })

  it('never stores the password itself', async () => {
    await signUp()
    expect(localStorage.getItem('afterglow:mock-api:v1')).not.toContain(PASSWORD)
  })

  it('answers a wrong password and an unknown email the same way (no enumeration)', async () => {
    await signUp()
    await api.logout()
    const wrong = await api
      .login({ email: 'ada@example.com', password: 'wrong-pass1' })
      .catch((e) => e)
    const unknown = await api
      .login({ email: 'who@example.com', password: 'wrong-pass1' })
      .catch((e) => e)
    expect(wrong).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' })
    expect(unknown).toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: wrong.message,
    })
  })

  it('slows sign-in down and asks for a human check, but never locks the owner out', async () => {
    const { vi } = await import('vitest')
    await signUp()
    await api.logout()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      expect(await fail(3)).toEqual([401, 401, 401])
      await expectCode(
        api.login({ email: 'ada@example.com', password: PASSWORD }),
        'CHALLENGE_REQUIRED',
        403,
      )
      const wrong = await api
        .login({ email: 'ada@example.com', password: 'bad-pass-1', challenge: 'preview-check' })
        .catch((e) => e)
      expect(wrong).toMatchObject({ status: 401, details: { challenge_required: true } })
      await expectCode(
        api.login({ email: 'ada@example.com', password: PASSWORD, challenge: 'preview-check' }),
        'RATE_LIMITED',
        429,
      )
      vi.setSystemTime(Date.now() + 31_000)
      expect(new Set(await fail(10, 'preview-check'))).toEqual(new Set([401]))
      const info = await api.login({
        email: 'ada@example.com',
        password: PASSWORD,
        challenge: 'preview-check',
      })
      expect(info.user?.email).toBe('ada@example.com')
    } finally {
      vi.useRealTimers()
    }
  })

  it('signs in and out', async () => {
    await signUp()
    await api.logout()
    expect((await api.session()).user).toBeNull()
    const info = await api.login({ email: 'ada@example.com', password: PASSWORD })
    expect(info.user?.email).toBe('ada@example.com')
    expect(info.profile?.name).toBe('Ada')
  })
})

describe('email tokens', () => {
  it('accepts a forgot-password request for any address, but emails only real accounts', async () => {
    await signUp()
    await api.forgotPassword('ghost@example.com')
    expect(outboxFor('ghost@example.com')).toHaveLength(0)
    await api.forgotPassword('ada@example.com')
    const reset = outboxFor('ada@example.com').find((m) => m.link.startsWith('/reset'))
    expect(reset).toBeDefined()
  })

  it('resets the password, signs out and the old password stops working', async () => {
    await signUp()
    await api.forgotPassword('ada@example.com')
    const link = outboxFor('ada@example.com').find((m) => m.link.startsWith('/reset'))?.link ?? ''
    const token = new URL(link, 'http://x').searchParams.get('token') ?? ''
    await expectCode(api.resetPassword(token, 'short'), 'VALIDATION_ERROR', 422)
    await api.resetPassword(token, 'newfilms5')
    expect((await api.session()).user).toBeNull()
    await expectCode(
      api.login({ email: 'ada@example.com', password: PASSWORD }),
      'INVALID_CREDENTIALS',
    )
    expect(
      (await api.login({ email: 'ada@example.com', password: 'newfilms5' })).user,
    ).not.toBeNull()
    await expectCode(api.resetPassword(token, 'another6x'), 'TOKEN_INVALID', 400)
  })

  it('Google sign-in links an existing email and marks it verified', async () => {
    await signUp()
    await api.logout()
    const info = await api.googleMock({ email: 'ada@example.com', name: 'Ada G' })
    expect(info.user).toMatchObject({ email_verified: true, display_name: 'Ada' })
    expect(info.user?.providers).toEqual(['password', 'google'])
  })
})

describe('profiles', () => {
  it('asks who is watching once there are two profiles', async () => {
    await signUp()
    await api.createProfile({ name: 'Tolu', kids: true, avatar: 'leaf' })
    await api.logout()
    const info = await api.login({ email: 'ada@example.com', password: PASSWORD })
    expect(info.profile).toBeNull()
    expect(info.profiles_count).toBe(2)
    expect(nextStep(info, '/watch/x')).toBe('/profiles?next=%2Fwatch%2Fx')
  })

  it('caps profiles at five, keeps the last one, and validates input', async () => {
    await signUp()
    await expectCode(api.createProfile({ name: '' }), 'VALIDATION_ERROR', 422)
    for (let i = 0; i < 4; i++) await api.createProfile({ name: `P${i}` })
    await expectCode(api.createProfile({ name: 'Six' }), 'PROFILE_LIMIT', 409)
    const { items } = await api.profiles()
    for (const p of items.slice(1)) await api.deleteProfile(p.id)
    await expectCode(api.deleteProfile(items[0]?.id ?? ''), 'LAST_PROFILE', 409)
  })

  it('refuses profile and library calls without a session', async () => {
    await expectCode(api.profiles(), 'UNAUTHENTICATED', 401)
    await expectCode(api.library(), 'UNAUTHENTICATED', 401)
  })

  it('gives kids profiles a 10+ age limit, enforced at playback', async () => {
    await signUp()
    const kid = await api.createProfile({ name: 'Tolu', kids: true })
    expect(kid.max_age).toBe(10)
    expect(allowedFor(kid, '10+')).toBe(true)
    expect(allowedFor(kid, '13+')).toBe(false)
    expect(allowedFor(kid, 'All')).toBe(true)
    const title = findTitle('eko-nights')
    if (!title) throw new Error('seed title missing')
    expect(() => playbackSession(title, null, Date.now(), { profile: kid })).toThrowError(
      expect.objectContaining({ code: 'TITLE_AGE_RESTRICTED', status: 403 }),
    )
  })

  it('lets a signed-in profile play titles guests cannot', async () => {
    const title = findTitle('eko-nights')
    if (!title) throw new Error('seed title missing')
    expect(title.guest_playback_allowed).toBe(false)
    await expectCode(api.playback('eko-nights'), 'GUEST_NOT_ALLOWED', 401)
    const info = await signUp()
    expect(info.profile).not.toBeNull()
    expect((await api.playback('eko-nights')).title_id).toBe(title.id)
  })
})

describe('guest → account merge', () => {
  const guest: Library = {
    watchlist: [
      { id: 'ttl_a', added_at: '2026-12-20T10:00:00.000Z' },
      { id: 'ttl_b', added_at: '2026-12-21T10:00:00.000Z' },
    ],
    progress: [
      record('ttl_a', '2026-12-22T10:00:00.000Z', 30, {
        e1: { position_sec: 5, duration_sec: 60, finished: false },
      }),
    ],
  }

  it('is lossless: every title kept, the newer progress wins, episodes from both', () => {
    const account: Library = {
      watchlist: [
        { id: 'ttl_b', added_at: '2026-12-19T10:00:00.000Z' },
        { id: 'ttl_c', added_at: '2026-12-18T10:00:00.000Z' },
      ],
      progress: [
        record('ttl_a', '2026-12-21T10:00:00.000Z', 50, {
          e2: { position_sec: 9, duration_sec: 60, finished: true },
        }),
        record('ttl_c', '2026-12-23T10:00:00.000Z', 12),
      ],
    }
    const merged = mergeLibraries(account, guest)
    expect(merged.watchlist.map((w) => w.id).sort()).toEqual(['ttl_a', 'ttl_b', 'ttl_c'])
    // The earliest "added" time is kept for a title on both lists.
    expect(merged.watchlist.find((w) => w.id === 'ttl_b')?.added_at).toBe(
      '2026-12-19T10:00:00.000Z',
    )
    const a = merged.progress.find((p) => p.title_id === 'ttl_a')
    expect(a?.position_sec).toBe(30)
    expect(Object.keys(a?.episodes ?? {}).sort()).toEqual(['e1', 'e2'])
    expect(merged.progress.map((p) => p.title_id)).toEqual(['ttl_c', 'ttl_a'])
  })

  it('is idempotent per Idempotency-Key and needs one', async () => {
    await signUp()
    await expectCode(api.mergeGuest(guest, ''), 'IDEMPOTENCY_KEY_REQUIRED', 400)
    const first = await api.mergeGuest(guest, 'key-1')
    await api.putWatchlist([])
    // A retried request with the same key changes nothing.
    const again = await api.mergeGuest(guest, 'key-1')
    expect(first.watchlist).toHaveLength(2)
    expect(again.watchlist).toHaveLength(0)
    expect((await api.mergeGuest(guest, 'key-2')).watchlist).toHaveLength(2)
  })

  it('keeps each profile’s library apart', async () => {
    await signUp()
    await api.putWatchlist([{ id: 'ttl_a', added_at: '2026-12-20T10:00:00.000Z' }])
    const kid = await api.createProfile({ name: 'Tolu', kids: true })
    await api.selectProfile(kid.id)
    expect((await api.library()).watchlist).toHaveLength(0)
    await api.putProgress(record('ttl_z', '2026-12-23T10:00:00.000Z', 20))
    expect((await api.library()).progress).toHaveLength(1)
    await expectCode(
      api.putProgress({ nope: 1 } as unknown as ProgressRecord),
      'VALIDATION_ERROR',
      422,
    )
  })
})

describe('device library sync', () => {
  it('lays unsent changes over the account copy, for exactly those titles', async () => {
    const { overlayPending } = await import('@/lib/account-sync')
    const account: Library = {
      watchlist: [{ id: 'ttl_a', added_at: '2026-12-20T10:00:00.000Z' }],
      progress: [
        record('ttl_a', '2026-12-20T10:00:00.000Z', 10),
        record('ttl_b', '2026-12-21T10:00:00.000Z', 20),
        record('ttl_c', '2026-12-19T10:00:00.000Z', 5),
      ],
    }
    const device: Library = {
      watchlist: [],
      progress: [
        record('ttl_a', '2026-12-23T10:00:00.000Z', 40),
        record('ttl_b', '2026-12-18T10:00:00.000Z', 1),
      ],
    }
    const out = overlayPending(account, device, {
      owner: 'p',
      watchlist: true,
      progress: ['ttl_a'],
      removed: ['ttl_c'],
    })
    // ttl_a: the device's newer position; ttl_b: not pending, so the account's; ttl_c: removed.
    expect(out.progress.map((p) => [p.title_id, p.position_sec])).toEqual([
      ['ttl_a', 40],
      ['ttl_b', 20],
    ])
    expect(out.watchlist).toEqual([])
  })

  it('a change left unsent when the page closes is sent on the next page load', async () => {
    const info = await signUp()
    const profile = info.profile!
    const { vi } = await import('vitest')
    const sync = await import('@/lib/account-sync')
    const { useProgress } = await import('@/lib/store/progress')
    await sync.syncForProfile(profile)
    vi.useFakeTimers()
    try {
      useProgress.setState({ entries: [record('ttl_a', '2026-12-23T10:00:00.000Z', 42)] })
      // Recorded on the device at once, before the delayed push.
      expect(JSON.parse(localStorage.getItem(sync.PENDING_KEY)!)).toMatchObject({
        owner: profile.id,
        progress: ['ttl_a'],
      })
    } finally {
      // "Page closed": the pending push never runs.
      vi.clearAllTimers()
      vi.useRealTimers()
    }
    expect((await api.library()).progress).toHaveLength(0)

    // Next page load: the account copy is still empty, but the device's change survives and is sent.
    vi.resetModules()
    const fresh = await import('@/lib/account-sync')
    const store = await import('@/lib/store/progress')
    await fresh.syncForProfile(profile)
    expect(store.useProgress.getState().entries.map((e) => e.position_sec)).toEqual([42])
    await vi.waitFor(async () => {
      expect((await api.library()).progress.map((e) => e.position_sec)).toEqual([42])
    })
    expect(localStorage.getItem(fresh.PENDING_KEY)).toBeNull()
  })
  it('keeps a change made while the account library loads, and sends it', async () => {
    const info = await signUp()
    const profile = info.profile!
    const { vi } = await import('vitest')
    const sync = await import('@/lib/account-sync')
    const { useWatchlist } = await import('@/lib/store/watchlist')
    // The client this module graph uses (an earlier test reset the modules).
    const { api } = await import('@/lib/api/client')
    await sync.syncForProfile(profile)
    await api.putWatchlist([{ id: 'ttl_server', added_at: '2026-12-20T10:00:00.000Z' }])

    // Next page load: the library request is slow; the viewer taps My list meanwhile.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const real = api.library.bind(api)
    const spy = vi.spyOn(api, 'library').mockImplementation(async (signal) => {
      await gate
      return real(signal)
    })
    try {
      const loading = sync.syncForProfile(profile)
      await vi.waitFor(() => expect(spy).toHaveBeenCalled())
      useWatchlist.getState().toggle('ttl_tapped')
      release()
      await loading
    } finally {
      spy.mockRestore()
    }
    // The tap survives the account copy arriving, beside what the account already had.
    expect(
      useWatchlist
        .getState()
        .items.map((e) => e.id)
        .sort(),
    ).toEqual(['ttl_server', 'ttl_tapped'])
    await vi.waitFor(async () => {
      expect((await api.library()).watchlist.map((e) => e.id).sort()).toEqual([
        'ttl_server',
        'ttl_tapped',
      ])
    })
  })

  it('replays only the viewer’s own edits, item by item', async () => {
    const { replayEdits } = await import('@/lib/account-sync')
    const account: Library = {
      watchlist: [
        { id: 'ttl_a', added_at: '2026-12-20T10:00:00.000Z' },
        { id: 'ttl_b', added_at: '2026-12-19T10:00:00.000Z' },
      ],
      progress: [record('ttl_a', '2026-12-20T10:00:00.000Z', 10)],
    }
    // The device still holds another cache (ttl_old): only the tapped items move across.
    const device: Library = {
      watchlist: [
        { id: 'ttl_new', added_at: '2026-12-24T10:00:00.000Z' },
        { id: 'ttl_old', added_at: '2026-12-01T10:00:00.000Z' },
      ],
      progress: [record('ttl_a', '2026-12-24T10:00:00.000Z', 55)],
    }
    const out = replayEdits(
      account,
      device,
      new Map([
        ['ttl_new', device.watchlist[0]!],
        ['ttl_b', null],
      ]),
      { changed: new Set(['ttl_a']), removed: new Set() },
    )
    expect(out.watchlist.map((e) => e.id)).toEqual(['ttl_new', 'ttl_a'])
    expect(out.progress.map((p) => p.position_sec)).toEqual([55])
  })

  it('keeps a tap made before the sync starts (the sync code still loading)', async () => {
    const info = await signUp()
    const profile = info.profile!
    const { vi } = await import('vitest')
    const sync = await import('@/lib/account-sync')
    const { api } = await import('@/lib/api/client')
    await sync.syncForProfile(profile)
    await api.putWatchlist([{ id: 'ttl_server', added_at: '2026-12-20T10:00:00.000Z' }])
    // Next page load: the tap lands before account-sync has even been loaded.
    vi.resetModules()
    const store = await import('@/lib/store/watchlist')
    await store.useWatchlist.persist.rehydrate()
    store.useWatchlist.getState().toggle('ttl_early')
    const fresh = await import('@/lib/account-sync')
    const freshApi = (await import('@/lib/api/client')).api
    await fresh.syncForProfile(profile)
    expect(
      store.useWatchlist
        .getState()
        .items.map((e) => e.id)
        .sort(),
    ).toEqual(['ttl_early', 'ttl_server'])
    await vi.waitFor(async () => {
      expect((await freshApi.library()).watchlist.map((e) => e.id).sort()).toEqual([
        'ttl_early',
        'ttl_server',
      ])
    })
  })
})

describe('redirects and the session hint', () => {
  it('only follows same-site paths after sign-in', () => {
    expect(safeNext('/watch/okada-kings?episode=e1')).toBe('/watch/okada-kings?episode=e1')
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      '',
      null,
      42,
    ]) {
      expect(safeNext(bad)).toBe('/home')
    }
    expect(safeNext('/%0d%0aSet-Cookie:x')).toBe('/%0d%0aSet-Cookie:x')
    expect(safeNext('/\nx')).toBe('/home')
  })

  it('marks <html> signed in with the profile initial, and clears it', () => {
    writeSessionHint({ i: 'A', a: 'gold' })
    const d = document.documentElement
    expect(d.hasAttribute('data-signed')).toBe(true)
    expect(d.getAttribute('data-avatar')).toBe('gold')
    expect(d.style.getPropertyValue('--me-initial')).toBe('"A"')
    expect(localStorage.getItem(SESSION_HINT_KEY)).toBe('{"i":"A","a":"gold"}')
    writeSessionHint(null)
    expect(d.hasAttribute('data-signed')).toBe(false)
    applySessionHint('{not json')
    expect(d.hasAttribute('data-signed')).toBe(false)
  })
})
