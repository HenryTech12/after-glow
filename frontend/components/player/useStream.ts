'use client'

import type Hls from 'hls.js'
import type { ErrorData } from 'hls.js'
import { type RefObject, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

import type { PlaybackSession, VideoCodec } from '@/lib/api/types'
import { levelCapIndex } from '@/lib/player/quality'
import { pickSource } from '@/lib/player/source'

export type StreamStatus = 'loading' | 'ready' | 'reconnecting' | 'failed'

export interface StreamTrack {
  name: string
  lang: string
}

export interface StreamState {
  /** hls.js over Media Source, or the browser's own HLS (iOS Safari without MSE). */
  engine: 'hls' | 'native' | null
  codec: VideoCodec | null
  status: StreamStatus
  /** Rendition heights, lowest first (hls.js only). */
  levels: number[]
  playingHeight: number | null
  audioTracks: StreamTrack[]
  audioTrack: number
}

const INITIAL: StreamState = {
  engine: null,
  codec: null,
  status: 'loading',
  levels: [],
  playingHeight: null,
  audioTracks: [],
  audioTrack: 0,
}

const MAX_NETWORK_RETRIES = 4
const MAX_MEDIA_RECOVERIES = 2

/** Waits until the browser reports a connection again. */
function whenOnline(signal: AbortSignal): Promise<void> {
  if (navigator.onLine) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => resolve()
    window.addEventListener('online', done, { once: true, signal })
  })
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => clearTimeout(t), { once: true })
  })

/**
 * Attaches a playback session to a <video>: picks the ladder (AV1 where it decodes smoothly,
 * else H.264), loads hls.js lazily (it stays out of every route's first JS), caps renditions to
 * the data mode, and recovers from network drops and media errors. Expired or refused URLs call
 * onExpired so the page can re-authorize and resume where playback stopped.
 */
export function useStream(
  videoRef: RefObject<HTMLVideoElement | null>,
  session: PlaybackSession,
  startAt: number,
  heightCap: number,
  onExpired: (position: number) => void,
) {
  const [attempt, setAttempt] = useState(0)
  // State belongs to one attachment (session + attempt); a new one starts from INITIAL.
  const [tagged, setState] = useState<{
    session: PlaybackSession | null
    attempt: number
    state: StreamState
  }>({ session: null, attempt: 0, state: INITIAL })
  const state = tagged.session === session && tagged.attempt === attempt ? tagged.state : INITIAL
  const hlsRef = useRef<Hls | null>(null)
  const resumeRef = useRef<number | null>(null)
  // Read at attach time only: a new start position or cap must not re-attach the stream.
  const readStart = useEffectEvent(() => startAt)
  const readCap = useEffectEvent(() => heightCap)
  const expire = useEffectEvent((position: number) => onExpired(position))

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const abort = new AbortController()
    const { signal } = abort
    const update = (patch: Partial<StreamState>) => {
      if (signal.aborted) return
      setState((t) => {
        const mine = t.session === session && t.attempt === attempt
        const s = mine ? t.state : INITIAL
        const keys = Object.keys(patch) as (keyof StreamState)[]
        if (mine && keys.every((k) => Object.is(s[k], patch[k]))) return t
        return { session, attempt, state: { ...s, ...patch } }
      })
    }
    // A retry resumes where playback stopped; otherwise start where the page asked.
    const startPosition = resumeRef.current ?? readStart()
    resumeRef.current = null

    const expired = () => Date.now() >= Date.parse(session.expires_at)

    async function attach(v: HTMLVideoElement) {
      const source = await pickSource(session.sources)
      if (signal.aborted) return
      const { default: HlsClass } = await import('hls.js')
      if (signal.aborted) return

      if (HlsClass.isSupported()) {
        const hls = new HlsClass({
          startPosition,
          // Conservative start on mobile data (spec 7.1): assume ~400 kbps until measured.
          abrEwmaDefaultEstimate: 400_000,
          capLevelToPlayerSize: true,
          maxBufferLength: 30,
          backBufferLength: 30,
        })
        hlsRef.current = hls
        let networkRetries = 0
        let mediaRecoveries = 0

        hls.on(HlsClass.Events.MANIFEST_PARSED, (_e, data) => {
          const levels = data.levels.map((l) => l.height)
          hls.autoLevelCapping = levelCapIndex(
            levels.map((height) => ({ height })),
            readCap(),
          )
          update({ engine: 'hls', codec: source.codec, levels, status: 'ready' })
        })
        hls.on(HlsClass.Events.LEVEL_SWITCHED, (_e, data) => {
          update({ playingHeight: hls.levels[data.level]?.height ?? null })
        })
        hls.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, (_e, data) => {
          update({
            audioTracks: data.audioTracks.map((t) => ({ name: t.name, lang: t.lang ?? '' })),
            audioTrack: hls.audioTrack,
          })
        })
        hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHED, (_e, data) => update({ audioTrack: data.id }))
        hls.on(HlsClass.Events.FRAG_LOADED, () => {
          networkRetries = 0
          update({ status: 'ready' })
        })
        hls.on(HlsClass.Events.ERROR, (_e, data: ErrorData) => {
          if (!data.fatal) return
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR) {
            const code = data.response?.code ?? 0
            if (code === 401 || code === 403 || expired()) {
              expire(v.currentTime)
              return
            }
            if (networkRetries >= MAX_NETWORK_RETRIES) {
              update({ status: 'failed' })
              return
            }
            networkRetries += 1
            update({ status: 'reconnecting' })
            // startLoad resumes fragment loading; a manifest that never loaded needs reloading.
            const manifestFailed =
              data.details === HlsClass.ErrorDetails.MANIFEST_LOAD_ERROR ||
              data.details === HlsClass.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
              data.details === HlsClass.ErrorDetails.MANIFEST_PARSING_ERROR
            void (async () => {
              await whenOnline(signal)
              await sleep(1000 * 2 ** (networkRetries - 1), signal)
              if (signal.aborted) return
              if (manifestFailed) hls.loadSource(source.url)
              else hls.startLoad(v.currentTime)
            })()
            return
          }
          if (
            data.type === HlsClass.ErrorTypes.MEDIA_ERROR &&
            mediaRecoveries < MAX_MEDIA_RECOVERIES
          ) {
            mediaRecoveries += 1
            if (mediaRecoveries === 2) hls.swapAudioCodec()
            hls.recoverMediaError()
            return
          }
          update({ status: 'failed' })
        })
        // Coming back online resumes loading at once instead of waiting for the next retry.
        window.addEventListener(
          'online',
          () => {
            if (hlsRef.current === hls) hls.startLoad(v.currentTime)
          },
          { signal },
        )
        hls.loadSource(source.url)
        hls.attachMedia(v)
        return
      }

      if (v.canPlayType('application/vnd.apple.mpegurl')) {
        const h264 = session.sources.find((s) => s.codec === 'h264') ?? source
        const load = (at: number) => {
          v.src = h264.url
          v.addEventListener(
            'loadedmetadata',
            () => {
              if (at > 0) v.currentTime = at
            },
            { once: true, signal },
          )
        }
        v.addEventListener(
          'error',
          () => {
            if (expired()) {
              expire(v.currentTime)
              return
            }
            const at = v.currentTime
            update({ status: 'reconnecting' })
            void whenOnline(signal).then(() => {
              if (!signal.aborted) {
                load(at)
                void v.play().catch(() => undefined)
              }
            })
          },
          { signal },
        )
        v.addEventListener('playing', () => update({ status: 'ready' }), { signal })
        load(startPosition)
        update({ engine: 'native', codec: 'h264', status: 'ready' })
        return
      }

      update({ status: 'failed' })
    }

    attach(video).catch(() => update({ status: 'failed' }))

    return () => {
      abort.abort()
      hlsRef.current?.destroy()
      hlsRef.current = null
      video.removeAttribute('src')
      video.load()
    }
    // A new session (re-authorization, next episode) or a manual retry re-attaches.
  }, [session, attempt, videoRef])

  // Data mode changes apply to the running stream without reloading it.
  useEffect(() => {
    const hls = hlsRef.current
    if (!hls || state.levels.length === 0) return
    hls.autoLevelCapping = levelCapIndex(
      state.levels.map((height) => ({ height })),
      heightCap,
    )
  }, [heightCap, state.levels])

  const setAudioTrack = useCallback((index: number) => {
    if (hlsRef.current) hlsRef.current.audioTrack = index
  }, [])

  /** Manual retry after a failure: re-attaches from the current position. */
  const retry = useCallback(() => {
    const video = videoRef.current
    if (video) resumeRef.current = video.currentTime
    setAttempt((n) => n + 1)
  }, [videoRef])

  return { ...state, setAudioTrack, retry }
}
