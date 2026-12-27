// Playback against the live contract (Increment 8, D-075): tokens swapped into media URLs, the
// first rung from network hints, quality-of-experience batches, the playback API area.
import { describe, expect, it } from 'vitest'

import { areaOf } from '@/lib/api/client'
import * as qoeModule from '@/lib/player/qoe'
import { QoeCollector } from '@/lib/player/qoe'
import { QoeRecorder } from '@/lib/player/qoeRecorder'
import { DEFAULT_START_BPS, isSlow, startEstimate } from '@/lib/player/startRate'
import { withToken } from '@/lib/player/token'

describe('media tokens', () => {
  it('swaps the path token and leaves other URLs alone', () => {
    const url = 'https://media.example/m/old.sig/titles/t1/a1/h264_360p/seg_00001.m4s'
    expect(withToken(url, 'new.sig')).toBe(
      'https://media.example/m/new.sig/titles/t1/a1/h264_360p/seg_00001.m4s',
    )
    expect(withToken('/media/sample/h264/master.m3u8', 'x')).toBe('/media/sample/h264/master.m3u8')
  })
})

describe('start rung', () => {
  it('follows the network hints', () => {
    expect(startEstimate(null)).toBe(DEFAULT_START_BPS)
    expect(startEstimate({ saveData: true, downlink: 10 })).toBe(300_000)
    expect(startEstimate({ effectiveType: '2g' })).toBe(150_000)
    expect(startEstimate({ effectiveType: '3g', downlink: 1.5 })).toBe(DEFAULT_START_BPS)
    expect(startEstimate({ effectiveType: '4g', downlink: 10 })).toBe(900_000)
    expect(startEstimate({ effectiveType: '4g', downlink: 2.5 })).toBe(900_000)
    expect(startEstimate({ effectiveType: '4g', downlink: 2, rtt: 50 })).toBe(900_000)
    expect(startEstimate({ effectiveType: '4g' })).toBe(900_000)
  })

  it('starts slow connections at 240p, whatever their label', () => {
    // Chrome under its Slow 4G profile reports 4g with 1.55 Mb/s and 150 ms.
    expect(isSlow({ effectiveType: '4g', downlink: 1.55, rtt: 150 })).toBe(true)
    expect(startEstimate({ effectiveType: '4g', downlink: 1.55, rtt: 150 })).toBe(DEFAULT_START_BPS)
    expect(startEstimate({ effectiveType: '4g', downlink: 8, rtt: 300 })).toBe(DEFAULT_START_BPS)
    expect(startEstimate({ effectiveType: '3g', downlink: 5 })).toBe(DEFAULT_START_BPS)
    expect(isSlow({ effectiveType: '4g', downlink: 8.75, rtt: 50 })).toBe(false)
  })
})

describe('quality of experience', () => {
  it('measures startup, rebuffering and the bitrate played, in numbered deltas', () => {
    let t = 0
    const q = new QoeCollector(() => t)
    expect(q.take()).toBeNull()
    q.setCodec('h264')
    q.asked()
    q.rendition(360, 600_000)
    t = 1200
    q.playing()
    t = 11_200
    q.stalled() // 10 s played at 600 kb/s
    t = 13_200
    q.rendition(720, 2_000_000)
    q.playing() // 2 s rebuffering
    t = 18_200
    q.error(17.04, 'fragLoadError', false)
    const first = q.take()
    expect(first).toEqual({
      seq: 1,
      codec: 'h264',
      startup_ms: 1200,
      start_height: 360,
      max_height: 720,
      played_sec: 15,
      rebuffer_sec: 2,
      rebuffer_count: 1,
      bits: 10 * 600_000 + 5 * 2_000_000,
      errors: [{ at: 17, code: 'fragLoadError', fatal: false }],
    })
    // The next batch holds only what happened since; startup is sent once.
    t = 20_200
    q.paused()
    const second = q.take()
    expect(second).toMatchObject({ seq: 2, startup_ms: null, played_sec: 2, rebuffer_count: 0 })
    expect(q.take()).toBeNull()
  })

  it('does not count seeking or the wait before the first frame as rebuffering', () => {
    let t = 0
    const q = new QoeCollector(() => t)
    q.asked()
    q.stalled() // before the first frame: startup, not a stall
    t = 3000
    q.playing()
    expect(q.take()).toMatchObject({ startup_ms: 3000, rebuffer_count: 0, rebuffer_sec: 0 })
  })
})

describe('playback API area', () => {
  it('sends playback to its own area; translation stays on the mock', () => {
    expect(areaOf('/playback/okada-kings')).toBe('playback')
    expect(areaOf('/playback/sessions/ps_1/heartbeat')).toBe('playback')
    expect(areaOf('/playback/sessions/ps_1/end')).toBe('playback')
    expect(areaOf('/me/playback-preferences')).toBe('playback')
    expect(areaOf('/playback/okada-kings/subtitles/es')).toBeNull()
  })
})

describe('QoE recorder (D-078)', () => {
  it('queues events until the collector loads, then batches them at their original times', async () => {
    let t = 0
    let release: () => void = () => undefined
    const loaded = new Promise<typeof qoeModule>((resolve) => {
      release = () => resolve(qoeModule)
    })
    const rec = new QoeRecorder(
      () => t,
      () => loaded,
    )
    const ref = new QoeCollector(() => t)
    const both = (f: (q: QoeRecorder | QoeCollector) => void) => {
      f(rec)
      f(ref)
    }
    both((q) => q.setCodec('h264'))
    both((q) => q.asked())
    both((q) => q.rendition(360, 600_000))
    t = 1200
    both((q) => q.playing())
    t = 11_200
    both((q) => q.stalled())
    // Not loaded yet: nothing to send, and nothing lost.
    expect(rec.take()).toBeNull()
    release()
    await loaded
    await Promise.resolve()
    t = 13_200
    both((q) => q.playing())
    both((q) => q.error(12.5, 'fragLoadError', false))
    t = 20_000
    const batch = rec.take()
    expect(batch).toEqual(ref.take())
    expect(batch).toMatchObject({ seq: 1, startup_ms: 1200, rebuffer_count: 1, rebuffer_sec: 2 })
  })
})
