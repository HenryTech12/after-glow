// A long pause gives the screen back (D-076): pressing play holds the picture until a heartbeat
// that says "playing" has claimed a screen, then plays, or stops with the limit message.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { usePlaybackSession } from '@/components/player/usePlaybackSession'
import { ApiError, api } from '@/lib/api/client'
import type { PlaybackHeartbeat, PlaybackSession } from '@/lib/api/types'

const session = {
  session_id: 'pbs_test',
  session_key: 'k'.repeat(32),
  heartbeat_sec: 15,
  token: 'tok.first',
  expires_at: new Date(Date.now() + 900_000).toISOString(),
} as PlaybackSession

const answer = (holds: boolean): PlaybackHeartbeat => ({
  token: 'tok.next',
  expires_at: new Date(Date.now() + 900_000).toISOString(),
  heartbeat_sec: 15,
  holds_screen: holds,
})

function video() {
  const v = document.createElement('video')
  let paused = true
  Object.defineProperty(v, 'paused', { get: () => paused })
  v.pause = vi.fn(() => {
    paused = true
  })
  v.play = vi.fn(() => {
    paused = false
    return Promise.resolve()
  })
  return v
}

/** Lets the heartbeat's promise chain settle. */
const settle = () => act(async () => vi.advanceTimersByTimeAsync(1))

describe('a stream paused long enough to give its screen back', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(api, 'playbackEnd').mockResolvedValue(undefined as never)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('claims a screen before it plays again', async () => {
    const v = video()
    const ref = { current: v }
    const beat = vi
      .spyOn(api, 'playbackHeartbeat')
      .mockResolvedValueOnce(answer(false))
      .mockResolvedValueOnce(answer(true))
    const { result } = renderHook(() => usePlaybackSession(session, ref))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(beat).toHaveBeenLastCalledWith('pbs_test', expect.objectContaining({ playing: false }))

    // The viewer presses play: the picture waits for the claim.
    v.dispatchEvent(new Event('play'))
    expect(v.pause).toHaveBeenCalledTimes(1)
    await settle()
    expect(beat).toHaveBeenCalledTimes(2)
    expect(beat).toHaveBeenLastCalledWith('pbs_test', expect.objectContaining({ playing: true }))
    expect(v.play).toHaveBeenCalledTimes(1)
    expect(result.current.stopped).toBeNull()

    // Holding a screen again, play no longer waits.
    v.dispatchEvent(new Event('play'))
    expect(v.pause).toHaveBeenCalledTimes(1)
  })

  it('stops with the limit message when the screens were taken meanwhile', async () => {
    const v = video()
    const ref = { current: v }
    vi.spyOn(api, 'playbackHeartbeat')
      .mockResolvedValueOnce(answer(false))
      .mockRejectedValueOnce(
        new ApiError(409, 'STREAM_LIMIT', 'You’re already watching on 2 screens.'),
      )
    const { result } = renderHook(() => usePlaybackSession(session, ref))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    v.dispatchEvent(new Event('play'))
    await settle()
    expect(v.play).not.toHaveBeenCalled()
    expect(result.current.stopped?.code).toBe('STREAM_LIMIT')
  })

  it('plays at once while it still holds its screen', async () => {
    const v = video()
    const ref = { current: v }
    const beat = vi.spyOn(api, 'playbackHeartbeat').mockResolvedValue(answer(true))
    renderHook(() => usePlaybackSession(session, ref))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    v.dispatchEvent(new Event('play'))
    expect(v.pause).not.toHaveBeenCalled()
    expect(beat).toHaveBeenCalledTimes(1)
  })
})
