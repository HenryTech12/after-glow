import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { api } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import { isCanonicalPartyCode, PARTY_CODE_ALPHABET } from '@/lib/party/code'
import { bestOffset, clockOffset, correction, expectedPosition } from '@/lib/party/sync'
import { resetAccounts } from '@/mocks/data/accounts'
import { generatePartyCode, partyStatus, resetSocial, setSocialClock } from '@/mocks/data/social'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'
const key = () => crypto.randomUUID()

async function expectCode(p: Promise<unknown>, code: string, status?: number) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toMatchObject(status ? { code, status } : { code })
}

async function signUp(email: string, name: string) {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
}
async function signIn(email: string) {
  await api.logout().catch(() => undefined)
  await api.login({ email, password: PASSWORD })
}

beforeEach(() => {
  resetAccounts()
  resetSocial()
  localStorage.clear()
})
afterEach(() => setSocialClock(null))

describe('party codes', () => {
  it('are GLOW-XXXX-XXXX from the unambiguous alphabet, and do not repeat', () => {
    const codes = new Set(Array.from({ length: 500 }, generatePartyCode))
    expect(codes.size).toBe(500)
    for (const c of codes) {
      expect(isCanonicalPartyCode(c)).toBe(true)
      for (const ch of c.slice(5).replace('-', '')) expect(PARTY_CODE_ALPHABET).toContain(ch)
    }
  })
})

describe('synced playback', () => {
  const pb = { position_sec: 10, playing: true, updated_at: '2026-12-23T20:00:00.000Z' }
  it('projects the host position on this device’s clock', () => {
    const local = Date.parse('2026-12-23T20:00:04.000Z')
    // This device runs 1 s behind the server.
    const offset = clockOffset('2026-12-23T20:00:05.000Z', local)
    expect(expectedPosition(pb, offset, local, 60)).toBeCloseTo(15)
    expect(expectedPosition({ ...pb, playing: false }, offset, local, 60)).toBe(10)
    expect(expectedPosition(pb, 0, local + 600_000, 60)).toBe(60)
  })
  it('leaves small drift, nudges the speed for medium drift and seeks only for large drift', () => {
    expect(correction(15.2, 15, true)).toEqual({ kind: 'none' })
    expect(correction(14.8, 15, true)).toEqual({ kind: 'none' })
    // Behind the room: faster, at most 25 %.
    const rate = (c: ReturnType<typeof correction>) => (c.kind === 'rate' ? c.rate : NaN)
    expect(rate(correction(14, 15, true))).toBeCloseTo(1.25)
    // Ahead: slower.
    const ahead = correction(15.9, 15, true)
    expect(ahead.kind === 'rate' && ahead.rate < 0.95 && ahead.rate >= 0.75).toBe(true)
    // The nudge grows with the drift, from 5 %.
    expect(rate(correction(14.6, 15, true))).toBeCloseTo(1.15)
    expect(rate(correction(14.65, 15, true))).toBeCloseTo(1.125)
    // Drift the speed cannot close within 5 s jumps; and paused, speed cannot help.
    expect(correction(13.9, 15, true)).toEqual({ kind: 'seek', to: 15 })
    expect(correction(14, 15, false)).toEqual({ kind: 'seek', to: 15 })
    // A speed change under way runs on past the dead band's edge, to 0.1 s.
    expect(correction(14.8, 15, true, true).kind).toBe('rate')
    expect(correction(14.95, 15, true, true)).toEqual({ kind: 'none' })
  })
  it('brings drift the speed can fix back inside the dead band within 5 s', () => {
    // Checked once a second, as the room does, the first check a whole second late, for every
    // drift up to the seek threshold.
    for (let d = -100; d <= 100; d += 5) {
      const drift = d / 100
      let local = 100 - drift + 1
      let room = 101
      let rate = 1
      let t = 1
      let settled = -1
      while (t < 15) {
        if (settled < 0 && Math.abs(room - local) <= 0.3) settled = t
        const fix = correction(local, room, true, rate !== 1)
        rate = fix.kind === 'rate' ? fix.rate : 1
        if (fix.kind === 'seek') local = fix.to
        if (settled >= 0 && rate === 1) break
        local += rate
        room += 1
        t += 1
      }
      expect(settled, `drift ${drift} s`).toBeLessThanOrEqual(5)
      // Then it runs on to near the room, not to the dead band's edge.
      if (Math.abs(drift) > 0.3)
        expect(Math.abs(room - local), `drift ${drift} s`).toBeLessThan(0.11)
    }
  })
  it('estimates the clock offset from the quickest pings', () => {
    expect(bestOffset([])).toBeNull()
    // Server 5 s ahead; the slow ping (2 s round trip, asymmetric) is left out.
    const fast = { sent: 1000, server: 6050, received: 1100 }
    const slow = { sent: 2000, server: 8500, received: 4000 }
    const fast2 = { sent: 3000, server: 8060, received: 3120 }
    expect(bestOffset([slow, fast, fast2])).toBeCloseTo(5000, -1)
  })
  it('works out a party’s status from its schedule', () => {
    const p = {
      starts_at: '2026-12-23T20:00:00.000Z',
      runtime_sec: 3600,
      cancelled: false,
      ended_at: null,
    }
    const at = (s: string) => partyStatus(p, Date.parse(s))
    expect(at('2026-12-23T19:59:00Z')).toBe('scheduled')
    expect(at('2026-12-23T20:30:00Z')).toBe('live')
    expect(at('2026-12-23T21:31:00Z')).toBe('ended')
    expect(partyStatus({ ...p, cancelled: true }, Date.parse('2026-12-23T20:30:00Z'))).toBe(
      'cancelled',
    )
  })
})

describe('watch parties', () => {
  it('are for accounts only', async () => {
    await expectCode(socialApi.parties('live'), 'UNAUTHENTICATED', 401)
    await expectCode(socialApi.joinWithCode('GLOW-ABCD-EFGH', key()), 'UNAUTHENTICATED', 401)
  })

  it('start with seeded invites, a live party, an upcoming one and a recap', async () => {
    await signUp('ada@example.com', 'Ada')
    const [invites, live, upcoming, past] = await Promise.all([
      socialApi.parties('invites'),
      socialApi.parties('live'),
      socialApi.parties('upcoming'),
      socialApi.parties('past'),
    ])
    expect(invites.items.map((p) => [p.host.name, p.request])).toEqual([
      ['Amaka', false],
      ['Luca', true],
      ['Ji-woo', false],
    ])
    expect(live.items[0]?.title.slug).toBe('danfo-diaries')
    expect(live.items[0]?.members.some((m) => m.name === 'Ada')).toBe(true)
    expect(upcoming.items).toHaveLength(1)
    expect(past.items[0]?.recap?.top_reactions[0]).toEqual({ emoji: '🔥', count: 41 })
    // Other people's party codes are never sent.
    expect([...invites.items, ...live.items].every((p) => p.code === null)).toBe(true)
  })

  it('accept an invite in one step; decline hides the party', async () => {
    await signUp('ada@example.com', 'Ada')
    const [soon, later] = (await socialApi.parties('invites')).items.filter((p) => !p.request)
    const accepted = await socialApi.accept(soon!.id)
    expect(accepted.role).toBe('member')
    expect(accepted.reminder).toBe(true)
    await socialApi.decline(later!.id)
    await expectCode(socialApi.party(later!.id), 'PARTY_NOT_FOUND', 404)
    await expectCode(socialApi.accept(soon!.id), 'INVITE_CLOSED', 409)
    expect((await socialApi.parties('invites')).items.filter((p) => !p.request)).toHaveLength(0)
  })

  it('Party requests: accept or ignore, never on Home, hidden when turned off (D-083)', async () => {
    await signUp('ada@example.com', 'Ada')
    const request = (await socialApi.parties('invites')).items.find((p) => p.request)!
    expect(request.host.name).toBe('Luca')
    expect((await socialApi.homeParties()).invite?.request).toBe(false)
    const notes = await socialApi.notifications()
    expect(notes.items.find((n) => n.party_id === request.id)).toMatchObject({
      kind: 'party_request',
      actionable: true,
    })
    const settings = await api.settings()
    expect(settings.privacy.party_requests).toBe(true)
    await api.putSettings({ ...settings, privacy: { ...settings.privacy, party_requests: false } })
    expect((await socialApi.parties('invites')).items.some((p) => p.request)).toBe(false)
    await api.putSettings({ ...settings, privacy: { ...settings.privacy, party_requests: true } })
    const joined = await socialApi.accept(request.id)
    expect(joined.role).toBe('member')
    expect(joined.request).toBe(false)
  })

  it('ignoring a Party request is final', async () => {
    await signUp('ada@example.com', 'Ada')
    const request = (await socialApi.parties('invites')).items.find((p) => p.request)!
    await socialApi.decline(request.id)
    await expectCode(socialApi.party(request.id), 'PARTY_NOT_FOUND', 404)
    expect((await socialApi.parties('invites')).items.some((p) => p.request)).toBe(false)
  })

  it('host a party, then join it from another account with the code', async () => {
    await signUp('host@example.com', 'Host')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: ['per_amaka'],
    })
    expect(party.role).toBe('host')
    expect(party.status).toBe('live')
    expect(isCanonicalPartyCode(party.code ?? '')).toBe(true)
    expect(party.invited.map((p) => p.name)).toEqual(['Amaka'])

    await signUp('guest@example.com', 'Guest')
    await expectCode(socialApi.party(party.id), 'PARTY_NOT_FOUND', 404)
    const joined = await socialApi.joinWithCode(party.code!.toLowerCase().replace(/-/g, ' '), key())
    expect(joined.status).toBe('joined')
    expect(joined.party.role).toBe('member')
    expect(joined.party.code).toBeNull()
    // Members cannot use host controls.
    await expectCode(socialApi.regenerateCode(party.id), 'PARTY_HOST_ONLY', 403)
    await expectCode(
      socialApi.setPlayback(party.id, { position_sec: 3, playing: true }),
      'PARTY_HOST_ONLY',
      403,
    )
  })

  it('reject bad codes the same way, lock after five tries, and retire regenerated codes', async () => {
    await signUp('host@example.com', 'Host')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: [],
    })
    const old = party.code!
    const fresh = (await socialApi.regenerateCode(party.id)).code!
    expect(fresh).not.toBe(old)

    await signUp('guest@example.com', 'Guest')
    await expectCode(socialApi.joinWithCode(old, key()), 'PARTY_CODE_INVALID', 404)
    await expectCode(socialApi.joinWithCode('GLOW-0000-0000', key()), 'PARTY_CODE_INVALID', 404)
    await expectCode(socialApi.joinWithCode('nonsense', key()), 'PARTY_CODE_INVALID', 404)
    await expectCode(socialApi.joinWithCode('GLOW-ABCD-EFGH', key()), 'PARTY_CODE_INVALID', 404)
    await expectCode(socialApi.joinWithCode('GLOW-ABCD-EFGJ', key()), 'PARTY_CODE_INVALID', 404)
    // Locked now, even with the right code.
    await expectCode(socialApi.joinWithCode(fresh, key()), 'PARTY_CODE_LOCKED', 429)
  })

  it('respect locked parties and host approval of code joins', async () => {
    await signUp('host@example.com', 'Host')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: [],
    })
    await socialApi.updateParty(party.id, { locked: true })
    await signUp('guest@example.com', 'Guest')
    await expectCode(socialApi.joinWithCode(party.code!, key()), 'PARTY_LOCKED', 403)

    await signIn('host@example.com')
    await socialApi.updateParty(party.id, { locked: false, approve_code_joins: true })
    await signIn('guest@example.com')
    const pending = await socialApi.joinWithCode(party.code!, key())
    expect(pending.status).toBe('pending')
    await expectCode(socialApi.messages(party.id), 'PARTY_NOT_JOINED', 403)

    await signIn('host@example.com')
    const withRequest = await socialApi.party(party.id)
    expect(withRequest.requests.map((r) => r.name)).toEqual(['Guest'])
    await socialApi.answerRequest(party.id, withRequest.requests[0]!.id, true)
    await signIn('guest@example.com')
    expect((await socialApi.party(party.id)).role).toBe('member')
  })

  it('check each member’s profile age, not just the host’s', async () => {
    await signUp('host@example.com', 'Host')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: [],
    })
    await signUp('family@example.com', 'Family')
    const kids = await api.createProfile({ name: 'Kid', kids: true })
    await api.selectProfile(kids.id)
    const title = await api.title('okada-kings')
    const kidsMayWatch = Number.parseInt(title.age_rating, 10) <= 10 || title.age_rating === 'All'
    if (kidsMayWatch) {
      expect((await socialApi.joinWithCode(party.code!, key())).status).toBe('joined')
    } else {
      await expectCode(socialApi.joinWithCode(party.code!, key()), 'AGE_RESTRICTED', 403)
    }
  })

  it('chat with slow mode, host mute and host removal', async () => {
    await signUp('host@example.com', 'Host')
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: [],
    })
    await signUp('guest@example.com', 'Guest')
    await socialApi.joinWithCode(party.code!, key())
    const msg = await socialApi.sendMessage(party.id, 'Hello room', null)
    expect(msg.author?.name).toBe('Guest')
    await expectCode(socialApi.sendMessage(party.id, 'Again', null), 'SLOW_MODE', 429)

    await signIn('host@example.com')
    const guestId = (await socialApi.party(party.id)).members[0]!.id
    const reply = await socialApi.sendMessage(party.id, 'Welcome!', msg.id)
    expect(reply.reply_to?.text).toBe('Hello room')
    await socialApi.muteMember(party.id, guestId, true)
    await signIn('guest@example.com')
    await expectCode(socialApi.sendMessage(party.id, 'Hi?', null), 'PARTY_MUTED', 403)
    await signIn('host@example.com')
    await socialApi.removeMember(party.id, guestId)
    await signIn('guest@example.com')
    await expectCode(socialApi.party(party.id), 'PARTY_NOT_FOUND', 404)
    await expectCode(socialApi.joinWithCode(party.code!, key()), 'PARTY_CODE_INVALID', 404)
  })

  it('cancelling ends the code and tells the members', async () => {
    await signUp('host@example.com', 'Host')
    const later = new Date(Date.now() + 3_600_000).toISOString()
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: later,
      people: [],
    })
    expect(party.status).toBe('scheduled')
    await signUp('guest@example.com', 'Guest')
    await socialApi.joinWithCode(party.code!, key())
    await signIn('host@example.com')
    await socialApi.cancel(party.id)
    await signIn('guest@example.com')
    const { items } = await socialApi.notifications()
    expect(items[0]).toMatchObject({
      kind: 'party_cancelled',
      title: 'Host cancelled the watch party',
    })
    await expectCode(socialApi.joinWithCode(party.code!, key()), 'PARTY_CODE_INVALID', 404)
  })
})

describe('notifications', () => {
  it('list invites with actions, mark them read, and follow in-app preferences', async () => {
    await signUp('ada@example.com', 'Ada')
    const first = await socialApi.notifications()
    expect(first.unread).toBe(6)
    const invite = first.items.find((n) => n.kind === 'party_invite')
    expect(invite?.actionable).toBe(true)
    await socialApi.accept(invite!.party_id!)
    const after = await socialApi.notifications()
    expect(after.items.find((n) => n.id === invite!.id)).toMatchObject({
      actionable: false,
      read: true,
    })
    await socialApi.markRead()
    expect((await socialApi.notifications()).unread).toBe(0)

    const settings = await api.settings()
    settings.notifications.party_invites.in_app = false
    await api.putSettings(settings)
    expect((await socialApi.notifications()).items.some((n) => n.kind === 'party_invite')).toBe(
      false,
    )
  })

  it('remind ten minutes before a party starts', async () => {
    await signUp('ada@example.com', 'Ada')
    const soon = (await socialApi.parties('invites')).items[0]!
    await socialApi.accept(soon.id)
    const start = Date.parse(soon.starts_at)
    setSocialClock(() => start - 9 * 60_000)
    const { items } = await socialApi.notifications()
    expect(items[0]).toMatchObject({
      kind: 'party_reminder',
      title: 'Owambe Season starts in 10 minutes',
    })
    setSocialClock(() => start + 60_000)
    expect((await socialApi.notifications()).items[0]?.kind).toBe('party_live')
  })

  it('go with the account when it is deleted, and come with the data export', async () => {
    await signUp('ada@example.com', 'Ada')
    await socialApi.createParty({ title_id: 'okada-kings', starts_at: null, people: [] })
    const data = await api.exportData()
    expect((data.watch_parties as unknown[]).length).toBeGreaterThan(0)
    expect((data.notifications as unknown[]).length).toBe(5)
    await api.deleteAccount('ada@example.com', PASSWORD)
    // Erased once the 7-day grace period ends (D-066); then the address is free again.
    const { vi } = await import('vitest')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 7 * 86_400_000 + 60_000)
      await signUp('ada@example.com', 'Ada')
      expect((await socialApi.parties('hosting')).items).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
