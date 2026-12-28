'use client'

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ApiError, api } from '@/lib/api/client'
import type { PlaybackSession } from '@/lib/api/types'
import { QoeRecorder } from '@/lib/player/qoeRecorder'
import type { TokenBox } from '@/lib/player/token'

/** Errors that end a stream for good: no retry brings it back without the viewer acting. */
const FINAL = new Set([
  'STREAM_LIMIT',
  'TITLE_NOT_AVAILABLE_IN_REGION',
  'TITLE_AGE_RESTRICTED',
  'TITLE_NOT_FOUND',
  'DRM_REQUIRED',
  'EMAIL_NOT_VERIFIED',
  'GUEST_NOT_ALLOWED',
  'PROFILE_REQUIRED',
  'ACCOUNT_CLOSING',
])

export interface LiveSession {
  /** Read by the stream's loader on every request. */
  tokens: TokenBox
  /** The current token, for URLs React renders (subtitles, thumbnails, the poster). */
  token: string
  qoe: QoeRecorder
  /** Renews the token now (a segment was refused); false when the session cannot go on. */
  refresh: () => Promise<boolean>
  /** Set when the server ended this stream (stream limit, rights withdrawn). */
  stopped: ApiError | null
  /** When the current token stops working (ms since epoch). */
  expiresAt: () => number
}

/**
 * Keeps a playback session alive (D-075): a heartbeat every `heartbeat_sec` re-checks the
 * rights and the stream limit on the server and hands back the next media token, long before
 * the current one ends, so tokens never run out mid-film. Each heartbeat carries the quality-
 * of-experience batch since the last. When the page goes away the stream is ended at once
 * (sent with keepalive), freeing it for another screen. After a long pause the server gives
 * the screen back (D-076); pressing play then holds the picture until a heartbeat that says
 * "playing" has claimed a screen again, or shows why it could not.
 */
export function usePlaybackSession(
  session: PlaybackSession,
  videoRef: RefObject<HTMLVideoElement | null>,
): LiveSession {
  // One token box and one QoE record per session.
  const { tokens, qoe } = useMemo(
    () => ({ tokens: { current: session.token } as TokenBox, qoe: new QoeRecorder() }),
    [session.token],
  )
  const expiry = useRef(Date.parse(session.expires_at))
  const [tagged, setTagged] = useState({ session, token: session.token })
  const token = tagged.session === session ? tagged.token : session.token
  const [stoppedFor, setStopped] = useState<{ session: PlaybackSession; error: ApiError } | null>(
    null,
  )
  const stopped = stoppedFor?.session === session ? stoppedFor.error : null
  const inFlight = useRef<Promise<boolean> | null>(null)
  const ended = useRef(false)
  const holdsScreen = useRef(true)

  const beat = useCallback(
    (playing?: boolean): Promise<boolean> => {
      if (ended.current) return Promise.resolve(false)
      inFlight.current ??= (async () => {
        const video = videoRef.current
        const batch = qoe.take()
        try {
          const next = await api.playbackHeartbeat(session.session_id, {
            key: session.session_key,
            position_sec: video ? Math.max(0, video.currentTime) : 0,
            playing: playing ?? (video ? !video.paused : false),
            qoe: batch,
          })
          holdsScreen.current = next.holds_screen
          tokens.current = next.token
          expiry.current = Date.parse(next.expires_at)
          setTagged({ session, token: next.token })
          return true
        } catch (err) {
          if (err instanceof ApiError && (FINAL.has(err.code) || err.status === 404)) {
            ended.current = true
            if (err.status !== 404) setStopped({ session, error: err })
            return false
          }
          // Offline or the API is busy: the token still has minutes left; the next beat retries.
          return Date.now() < expiry.current
        } finally {
          inFlight.current = null
        }
      })()
      return inFlight.current
    },
    [qoe, session, tokens, videoRef],
  )

  useEffect(() => {
    ended.current = false
    expiry.current = Date.parse(session.expires_at)
    const every = Math.max(15, session.heartbeat_sec) * 1000
    const timer = window.setInterval(() => void beat(), every)
    const end = () => {
      if (ended.current) return
      ended.current = true
      void api
        .playbackEnd(session.session_id, {
          key: session.session_key,
          // Where the page left the film: the last stretch counts towards retention (D-091).
          position_sec: videoRef.current ? Math.max(0, videoRef.current.currentTime) : null,
          qoe: qoe.take(),
        })
        .catch(() => undefined)
    }
    // pagehide fires when a tab closes or the page goes into the back/forward cache.
    window.addEventListener('pagehide', end)
    // A page brought back from the cache starts its stream again with a heartbeat.
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) {
        ended.current = false
        void beat()
      }
    }
    window.addEventListener('pageshow', show)
    // Play after a long pause: no picture until a screen is claimed again.
    const video = videoRef.current
    const claimed = new AbortController()
    const onPlay = () => {
      if (holdsScreen.current || !video) return
      video.pause()
      const ask = inFlight.current ? inFlight.current.then(() => beat(true)) : beat(true)
      void ask.then((ok) => {
        if (ok && holdsScreen.current) void video.play().catch(() => undefined)
      })
    }
    video?.addEventListener('play', onPlay, { signal: claimed.signal })
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pagehide', end)
      window.removeEventListener('pageshow', show)
      claimed.abort()
      holdsScreen.current = true
      end()
    }
  }, [beat, qoe, session, videoRef])

  return {
    tokens,
    token,
    qoe,
    refresh: useCallback(() => beat(), [beat]),
    stopped,
    expiresAt: useCallback(() => expiry.current, []),
  }
}
