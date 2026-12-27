import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DUCK_FACTOR, Ducker, RELEASE_MS } from '@/lib/party/call/duck'
import { AUDIO_CAPTURE, type CallPeer } from '@/lib/party/call/engine'
import { SimulatedEngine } from '@/lib/party/call/simulated'
import { MOBILE_VIDEO_TILES, noteSpeakers, videoTiles } from '@/lib/party/call/tiles'

const peer = (id: string, more: Partial<CallPeer> = {}): CallPeer => ({
  id,
  name: id,
  local: false,
  speaking: false,
  mic: true,
  camera: true,
  ...more,
})

describe('video tiles', () => {
  const peers = [
    peer('me', { local: true }),
    peer('a'),
    peer('b'),
    peer('c'),
    peer('d'),
    peer('e'),
    peer('quiet', { camera: false }),
  ]

  it('shows at most four video tiles on phones: you, then recent speakers', () => {
    const shown = videoTiles(peers, {
      pinned: null,
      max: MOBILE_VIDEO_TILES,
      recentSpeakers: ['d', 'b', 'e'],
    })
    expect(shown).toEqual(['me', 'd', 'b', 'e'])
  })

  it('always shows the pinned tile first, and never someone with the camera off', () => {
    const shown = videoTiles(peers, { pinned: 'c', max: 2, recentSpeakers: ['a'] })
    expect(shown).toEqual(['c', 'me'])
    expect(videoTiles(peers, { pinned: 'quiet', max: 8, recentSpeakers: [] })).not.toContain(
      'quiet',
    )
  })

  it('shows no video at all when the budget is zero', () => {
    expect(videoTiles(peers, { pinned: 'a', max: 0, recentSpeakers: [] })).toEqual([])
  })

  it('remembers the most recent speaker first, each once', () => {
    expect(noteSpeakers(['a', 'b', 'c'], ['c'])).toEqual(['c', 'a', 'b'])
    expect(noteSpeakers([], ['x', 'y'])).toEqual(['x', 'y'])
  })
})

describe('film ducking', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('lowers the film about 30% while someone speaks and restores it after', () => {
    const video = document.createElement('video')
    video.volume = 0.8
    const d = new Ducker(video)
    d.speaking(true)
    vi.advanceTimersByTime(300)
    expect(video.volume).toBeCloseTo(0.8 * DUCK_FACTOR, 3)
    d.speaking(false)
    vi.advanceTimersByTime(RELEASE_MS - 50)
    expect(video.volume).toBeCloseTo(0.8 * DUCK_FACTOR, 3)
    vi.advanceTimersByTime(400)
    expect(video.volume).toBeCloseTo(0.8, 3)
    d.dispose()
  })

  it('keeps the viewer’s own volume change while ducked', () => {
    const video = document.createElement('video')
    video.volume = 1
    const d = new Ducker(video)
    d.speaking(true)
    vi.advanceTimersByTime(300)
    video.volume = 0.35
    video.dispatchEvent(new Event('volumechange'))
    expect(d.level).toBeCloseTo(0.5, 3)
    d.speaking(false)
    vi.advanceTimersByTime(RELEASE_MS + 400)
    expect(video.volume).toBeCloseTo(0.5, 3)
    d.dispose()
    expect(video.volume).toBeCloseTo(0.5, 3)
  })
})

describe('simulated call (mock mode)', () => {
  const stopped: string[] = []
  const track = (kind: string) => ({ kind, stop: () => stopped.push(kind) })
  const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => ({
    getTracks: () => [track(c.audio ? 'audio' : 'video')],
  }))

  beforeEach(() => {
    stopped.length = 0
    getUserMedia.mockClear()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
  })

  const ticket = {
    url: 'ws://sfu',
    token: 't',
    room: 'party-1',
    identity: 'pp_me',
    can_video: true,
    expires_at: '2030-01-01T00:00:00Z',
  }

  it('joins with mic and camera off and asks for nothing until they are turned on', async () => {
    const e = new SimulatedEngine({ pp_me: 'Ada', pp_b: 'Bayo', pp_c: 'Chi' })
    await e.join(ticket, { mic: false, camera: false })
    const s = e.snapshot()
    expect(s.state).toBe('connected')
    expect(s.mic).toBe(false)
    expect(s.camera).toBe(false)
    expect(s.peers.map((p) => p.id)).toEqual(['pp_me', 'pp_b', 'pp_c'])
    expect(getUserMedia).not.toHaveBeenCalled()

    await e.setMic(true)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: AUDIO_CAPTURE })
    expect(AUDIO_CAPTURE).toMatchObject({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    })
    await e.setMic(false)
    expect(stopped).toContain('audio')
    await e.leave()
  })

  it('plays out the host muting someone and a dropped call', async () => {
    const e = new SimulatedEngine({ pp_me: 'Ada', pp_b: 'Bayo' })
    await e.join(ticket, { mic: true, camera: false })
    e.mutedRemote('pp_b')
    expect(e.snapshot().peers.find((p) => p.id === 'pp_b')?.mic).toBe(false)
    e.drop()
    expect(e.snapshot().state).toBe('dropped')
    expect(e.snapshot().peers).toEqual([])
    expect(stopped).toContain('audio')
  })
})
