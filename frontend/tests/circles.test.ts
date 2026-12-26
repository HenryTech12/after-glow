// Movie Circles in the preview (D-077): the mock keeps the API's rules (show all after
// finishing, kids profiles off, reports holding a comment, blocks, moderation), and the
// realtime client backfills, unwraps Data Saver batches and falls back to polling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { circlesApi } from '@/lib/api/circles'
import { api } from '@/lib/api/client'
import { studioApi } from '@/lib/api/studio'
import { resetAccounts } from '@/mocks/data/accounts'
import { resetCircles } from '@/mocks/data/circles'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'
const FILM = 'okada-kings'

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
  const { items } = await api.profiles()
  await api.selectProfile(items[0]!.id)
}

async function publicComment(text: string, at: number) {
  const s = await api.settings()
  await api.putSettings({ ...s, privacy: { ...s.privacy, circle_mode: 'public' } })
  return circlesApi.post(FILM, {
    text,
    movie_time_sec: at,
    spoiler: false,
    thread: 'scene',
    episode_id: null,
  })
}

beforeEach(() => {
  localStorage.clear()
  resetAccounts()
  resetCircles()
})

describe('Movie Circles rules in the mock', () => {
  it('opens Show all only once the viewer has finished', async () => {
    await expectCode(circlesApi.window(FILM, { to: 5, all: true }), 'CIRCLE_LOCKED', 403)
    const all = await circlesApi.window(FILM, { to: 5, all: true, finished: true })
    const upTo = await circlesApi.window(FILM, { to: 5 })
    expect(all.finished).toBe(true)
    expect(all.hidden_after).toBe(0)
    expect(all.items.length).toBe(upTo.items.length + upTo.hidden_after)
  })

  it('keeps circles off on kids profiles until turned on', async () => {
    await signUp('mum@example.com', 'Mum')
    const kid = await api.createProfile({ name: 'Tolu', kids: true })
    expect(kid.circles).toBe(false)
    await api.selectProfile(kid.id)
    await expectCode(circlesApi.window(FILM, { to: 5 }), 'CIRCLES_OFF', 403)
    await api.updateProfile(kid.id, { circles: true })
    await api.selectProfile(kid.id)
    expect((await circlesApi.window(FILM, { to: 5 })).items).toBeDefined()
  })

  it('holds a comment after three reports, still shown to its author', async () => {
    await signUp('ada@example.com', 'Ada')
    const c = await publicComment('a hot take', 3)
    await expectCode(circlesApi.report(c.id, 'abuse'), 'VALIDATION_ERROR', 422)
    for (const who of ['bo', 'chi', 'dayo']) {
      await signUp(`${who}@example.com`, who)
      expect((await circlesApi.window(FILM, { to: 5 })).items.some((x) => x.id === c.id)).toBe(true)
      await circlesApi.report(c.id, 'abuse')
    }
    expect((await circlesApi.window(FILM, { to: 5 })).items.some((x) => x.id === c.id)).toBe(false)
    await api.login({ email: 'ada@example.com', password: PASSWORD })
    expect((await circlesApi.window(FILM, { to: 5 })).items.some((x) => x.id === c.id)).toBe(true)
  })

  it('blocks hide an author until unblocked', async () => {
    await signUp('ada@example.com', 'Ada')
    const c = await publicComment('blockable words', 3)
    await signUp('bo@example.com', 'Bo')
    const b = await circlesApi.blockAuthor(c.id)
    expect(b.name).toBe('Ada')
    expect((await circlesApi.window(FILM, { to: 5 })).items.some((x) => x.id === c.id)).toBe(false)
    expect((await circlesApi.blocks()).items).toHaveLength(1)
    await circlesApi.unblock(b.id)
    expect((await circlesApi.window(FILM, { to: 5 })).items.some((x) => x.id === c.id)).toBe(true)
  })

  it('lets moderators hide, restore and pause authors; others are refused', async () => {
    await signUp('ada@example.com', 'Ada')
    const c = await publicComment('reported words', 3)
    await signUp('bo@example.com', 'Bo')
    await circlesApi.report(c.id, 'spam', 'selling things')
    await expectCode(studioApi.circleQueue('open'), 'STUDIO_FORBIDDEN', 403)
    await studioApi.previewRole('admin')
    const queue = await studioApi.circleQueue('open')
    expect(queue.items.map((i) => i.id)).toEqual([c.id])
    expect(queue.items[0]!.notes).toEqual(['selling things'])
    expect((await studioApi.moderateComment(c.id, 'hide')).status).toBe('hidden')
    expect((await studioApi.circleQueue('hidden')).items).toHaveLength(1)
    expect((await studioApi.moderateComment(c.id, 'restore')).status).toBe('visible')
    const ban = await studioApi.banAuthor(c.id, 1, 'spam')
    expect((await studioApi.circleBans()).items.map((b) => b.id)).toEqual([ban.id])
    await api.login({ email: 'ada@example.com', password: PASSWORD })
    await expectCode(publicComment('let me in', 9), 'CIRCLE_BANNED', 403)
  })

  it('lets moderators add, test and remove blocked words; fixed ones stay', async () => {
    await signUp('ada@example.com', 'Ada')
    await expectCode(studioApi.blockedWords(), 'STUDIO_FORBIDDEN', 403)
    await studioApi.previewRole('admin')
    const added = await studioApi.addBlockedWord('  KPAAKO ', 'pcm')
    expect(added).toMatchObject({ word: 'kpako', source: 'studio', language: 'pcm' })
    await expectCode(studioApi.addBlockedWord('kpako', ''), 'BLOCKED_WORD_EXISTS', 409)
    await expectCode(studioApi.addBlockedWord('!', ''), 'VALIDATION_ERROR', 422)
    const tried = await studioApi.testBlockedWords('K.p.a.k.o boy', 'gbese')
    expect(tried).toMatchObject({ refused: true, matches: ['kpako'] })
    expect((await studioApi.testBlockedWords('gbese o', 'gbese')).matches).toEqual(['gbese'])
    expect((await studioApi.testBlockedWords('lovely film')).refused).toBe(false)
    await expectCode(publicComment('kpako everywhere', 3), 'COMMENT_FILTERED', 422)
    await expectCode(studioApi.removeBlockedWord('idiot'), 'BLOCKED_WORD_FIXED', 409)
    await studioApi.removeBlockedWord('kpako')
    expect((await publicComment('kpako everywhere', 4)).text).toBe('kpako everywhere')
    const sources = new Set((await studioApi.blockedWords()).items.map((w) => w.source))
    expect(sources).toEqual(new Set(['built_in']))
  })
})

// ---- The realtime client (live transport) ------------------------------------------------------

class FakeSocket {
  static all: FakeSocket[] = []
  static OPEN = 1
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  constructor(public url: string) {
    FakeSocket.all.push(this)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  send(d: string) {
    this.sent.push(d)
  }
  receive(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
  close(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

async function liveRealtime() {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_API_MODE', 'live')
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.all = []
  return import('@/lib/realtime')
}

describe('realtime client', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('subscribes from the window’s last event and backfills after a reconnect', async () => {
    vi.useFakeTimers()
    const rt = await liveRealtime()
    const got: string[] = []
    rt.subscribe('circle:t1', (m) => m.type === 'comment' && got.push(m.comment.text), {
      since: '5-0',
      at: () => 42,
      low: true,
    })
    const first = FakeSocket.all[0]!
    first.open()
    expect(JSON.parse(first.sent.at(-1)!)).toMatchObject({
      type: 'subscribe',
      channel: 'circle:t1',
      since: '5-0',
      at: 42,
      rate: 'low',
    })
    // Data Saver batches arrive as one frame and are unwrapped in order.
    first.receive({
      type: 'batch',
      channel: 'circle:t1',
      events: [
        { type: 'comment', channel: 'circle:t1', id: '6-0', comment: { text: 'one' } },
        { type: 'comment', channel: 'circle:t1', id: '7-0', comment: { text: 'two' } },
      ],
    })
    expect(got).toEqual(['one', 'two'])
    first.close()
    await vi.advanceTimersByTimeAsync(2000)
    const second = FakeSocket.all[1]!
    second.open()
    expect(JSON.parse(second.sent.at(-1)!)).toMatchObject({ since: '7-0' })
    rt.resetRealtime()
  })

  it('polls when sockets keep failing, and stops once one opens', async () => {
    vi.useFakeTimers()
    const rt = await liveRealtime()
    const poll = vi.fn(async (since: string | undefined) => ({
      events: [
        {
          id: '9-0',
          event: { type: 'comment' as const, channel: 'circle:t1', comment: { text: since ?? '' } },
        },
      ],
      last_event_id: '9-0',
      gap: false,
      viewers: 3,
    }))
    const seen: string[] = []
    rt.subscribe('circle:t1', (m) => seen.push(m.type), { since: '1-0', poll: poll as never })
    for (let i = 0; i < rt.FAILED_CONNECTS_BEFORE_POLLING; i++) {
      FakeSocket.all.at(-1)!.close()
      await vi.advanceTimersByTimeAsync(40_000)
    }
    expect(poll).toHaveBeenCalled()
    expect(poll.mock.calls[0]![0]).toBe('1-0')
    expect(seen).toContain('comment')
    expect(seen).toContain('presence')
    FakeSocket.all.at(-1)!.open()
    const calls = poll.mock.calls.length
    await vi.advanceTimersByTimeAsync(rt.POLL_MS * 3)
    expect(poll.mock.calls.length).toBe(calls)
    rt.resetRealtime()
  })

  it('polls at once when refused for too many sockets, and asks again a minute later', async () => {
    vi.useFakeTimers()
    const rt = await liveRealtime()
    const poll = vi.fn(async () => ({ events: [], last_event_id: '', gap: false, viewers: 1 }))
    rt.subscribe('circle:t1', () => {}, { poll: poll as never })
    const refused = FakeSocket.all[0]!
    refused.open()
    refused.receive({ type: 'error', code: 'CONNECTION_LIMIT_ACCOUNT' })
    refused.close(rt.CONNECTION_LIMIT_CLOSE)
    await vi.advanceTimersByTimeAsync(10)
    expect(poll).toHaveBeenCalledTimes(1)
    // No reconnect storm: the next try waits the full minute.
    await vi.advanceTimersByTimeAsync(rt.LIMIT_RETRY_MS - 1000)
    expect(FakeSocket.all).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeSocket.all).toHaveLength(2)
    FakeSocket.all[1]!.open()
    const calls = poll.mock.calls.length
    await vi.advanceTimersByTimeAsync(rt.POLL_MS * 3)
    expect(poll.mock.calls.length).toBe(calls)
    rt.resetRealtime()
  })

  it('prefers polling on 2G-class networks', async () => {
    const rt = await liveRealtime()
    expect(rt.preferPolling('2g')).toBe(true)
    expect(rt.preferPolling('slow-2g')).toBe(true)
    expect(rt.preferPolling('3g')).toBe(false)
    expect(rt.preferPolling(undefined)).toBe(false)
  })
})
