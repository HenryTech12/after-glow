import { beforeEach, describe, expect, it } from 'vitest'

import { api } from '@/lib/api/client'
import type { AccountSettings } from '@/lib/api/types'
import { DEFAULT_SETTINGS, captionClasses, sanitizeSettings } from '@/lib/store/settings'
import { defaultSettings, deviceLabel, outboxFor, resetAccounts } from '@/mocks/data/accounts'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function expectCode(p: Promise<unknown>, code: string, status?: number) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject(status ? { code, status } : { code })
  return err
}

beforeEach(() => {
  resetAccounts()
  localStorage.clear()
})

describe('device settings', () => {
  it('fall back to defaults for anything stored that is not valid', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(
      sanitizeSettings({
        autoplayNext: 'yes',
        captionSize: 'huge',
        captionBackground: 'none',
        subtitleLanguage: '<script>',
        appLanguage: 'yo',
      }),
    ).toEqual({ ...DEFAULT_SETTINGS, captionBackground: 'none', appLanguage: 'yo' })
    expect(sanitizeSettings({ subtitleLanguage: 'pt-BR' }).subtitleLanguage).toBe('pt-BR')
  })

  it('size and background the captions', () => {
    expect(captionClasses('default', 'solid')).toContain('text-lg')
    expect(captionClasses('larger', 'translucent')).toContain('text-3xl')
    expect(captionClasses('large', 'none')).toContain('text-shadow')
  })

  it('label devices without fingerprinting them', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome on Android')
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari on iOS')
    expect(deviceLabel('')).toBe('Browser on this device')
  })
})

describe('account settings', () => {
  beforeEach(async () => {
    await signUpAndVerify({ email: 'ada@example.com', password: PASSWORD, display_name: 'Ada' })
  })

  it('start private: circle comments private, history only to you, invites from people you follow', async () => {
    const s = await api.settings()
    expect(s.privacy).toEqual({
      circle_mode: 'private',
      who_can_invite: 'following',
      party_requests: true,
      history_visibility: 'only_me',
    })
    expect(s.notifications.weekly_picks).toEqual({ in_app: false, push: false, email: false })
    expect(s.quiet_hours.enabled).toBe(false)
  })

  it('save changes, keep weekly picks email-only, and validate times, zones and choices', async () => {
    const next: AccountSettings = structuredClone(defaultSettings())
    next.notifications.new_episodes.email = true
    next.notifications.weekly_picks = { in_app: true, push: true, email: true }
    next.quiet_hours = { enabled: true, start: '23:30', end: '06:00', timezone: 'Europe/London' }
    next.privacy.circle_mode = 'anonymous'
    const saved = await api.putSettings(next)
    expect(saved.notifications.new_episodes.email).toBe(true)
    expect(saved.notifications.weekly_picks).toEqual({ in_app: false, push: false, email: true })
    expect((await api.settings()).quiet_hours.timezone).toBe('Europe/London')

    await expectCode(
      api.putSettings({ ...next, quiet_hours: { ...next.quiet_hours, start: '25:00' } }),
      'VALIDATION_ERROR',
      422,
    )
    await expectCode(
      api.putSettings({ ...next, quiet_hours: { ...next.quiet_hours, timezone: 'Mars/Base' } }),
      'VALIDATION_ERROR',
      422,
    )
    await expectCode(
      api.putSettings({
        ...next,
        privacy: { ...next.privacy, who_can_invite: 'strangers' as 'everyone' },
      }),
      'VALIDATION_ERROR',
      422,
    )
  })

  it('need a session', async () => {
    await api.logout()
    await expectCode(api.settings(), 'UNAUTHENTICATED', 401)
    await expectCode(api.exportData(), 'UNAUTHENTICATED', 401)
  })
})

describe('account management', () => {
  beforeEach(async () => {
    await signUpAndVerify({ email: 'ada@example.com', password: PASSWORD, display_name: 'Ada' })
  })

  it('changes the password only with the current one', async () => {
    const err = await expectCode(api.changePassword('wrong-pass1', 'newfilms5'), 'VALIDATION_ERROR')
    expect((err as { fieldErrors: () => Record<string, string> }).fieldErrors()).toEqual({
      current: 'Your current password is not right.',
    })
    await expectCode(api.changePassword(PASSWORD, 'short'), 'VALIDATION_ERROR', 422)
    await api.changePassword(PASSWORD, 'newfilms5')
    await api.logout()
    await expectCode(
      api.login({ email: 'ada@example.com', password: PASSWORD }),
      'INVALID_CREDENTIALS',
    )
    expect(
      (await api.login({ email: 'ada@example.com', password: 'newfilms5' })).user,
    ).not.toBeNull()
  })

  it('lists this device and signs out everywhere', async () => {
    const { items } = await api.sessions()
    expect(items).toHaveLength(1)
    expect(items[0]?.current).toBe(true)
    await api.signOutEverywhere()
    expect((await api.session()).user).toBeNull()
  })

  it('exports the account’s data without the password', async () => {
    await api.putWatchlist([{ id: 'ttl_a', added_at: '2026-12-20T10:00:00.000Z' }])
    const data = await api.exportData()
    expect(data.user.email).toBe('ada@example.com')
    expect(data.profiles).toHaveLength(1)
    expect(Object.values(data.libraries)[0]?.watchlist).toHaveLength(1)
    // `withheld` names what was left out; nothing else holds a password, salt or hash.
    const { withheld, ...rest } = data
    expect(withheld['users.password_hash']).toBeTruthy()
    expect(JSON.stringify(rest)).not.toMatch(/salt|hash|films4ever/)
  })

  it('deletes the account only when the email and password are confirmed', async () => {
    await expectCode(api.deleteAccount('someone@example.com', PASSWORD), 'VALIDATION_ERROR', 422)
    await expectCode(api.deleteAccount('ada@example.com', 'wrong-pass1'), 'VALIDATION_ERROR', 422)
    const { delete_after } = await api.deleteAccount(' ADA@example.com ', PASSWORD)
    // Deleted in 7 days (D-066); signed out now, and signing in does not undo it.
    const wait = Date.parse(delete_after) - Date.now()
    expect(wait).toBeGreaterThan(6.9 * 86_400_000)
    expect(wait).toBeLessThanOrEqual(7 * 86_400_000)
    expect((await api.session()).user).toBeNull()
    await expectCode(
      api.login({ email: 'ada@example.com', password: PASSWORD }),
      'ACCOUNT_DELETION_PENDING',
      409,
    )
    // The emailed link keeps it, once.
    const link = outboxFor('ada@example.com').find((m) => m.link.startsWith('/restore'))?.link
    const token = new URL(link ?? '/', 'http://x').searchParams.get('token') ?? ''
    await api.restoreAccount(token)
    await expectCode(api.restoreAccount(token), 'TOKEN_INVALID', 400)
    expect((await api.login({ email: 'ada@example.com', password: PASSWORD })).user).not.toBeNull()
  })

  it('erases an account once its 7 days have passed', async () => {
    const { vi } = await import('vitest')
    await api.deleteAccount('ada@example.com', PASSWORD)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 7 * 86_400_000 + 60_000)
      await expectCode(
        api.login({ email: 'ada@example.com', password: PASSWORD }),
        'INVALID_CREDENTIALS',
      )
      expect(outboxFor('ada@example.com')).toHaveLength(0)
      // The email can be used again.
      await signUpAndVerify({ email: 'ada@example.com', password: PASSWORD, display_name: 'Ada' })
    } finally {
      vi.useRealTimers()
    }
  })
})
