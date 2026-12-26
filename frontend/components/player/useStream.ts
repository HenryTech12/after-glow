'use client'

import type Hls from 'hls.js'
import type {
  ErrorData,
  HlsConfig,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
} from 'hls.js'
import { type RefObject, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

import type { PlaybackSession, VideoCodec } from '@/lib/api/types'
import { hlsWorkerPath } from '@/lib/player/hlsWorker'
import { levelCapIndex } from '@/lib/player/quality'
import { pickSource } from '@/lib/player/source'
import { networkHints, startEstimate } from '@/lib/player/startRate'
import { withToken } from '@/lib/player/token'

import type { LiveSession } from './usePlaybackSession'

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

/** Records what the viewer experiences, for the session's quality-of-experience batches. */
function watchExperience(v: HTMLVideoElement, qoe: LiveSession['qoe'], signal: AbortSignal) {
  const on = (type: string, fn: () => void) => v.addEventListener(type, fn, { signal })
  on('play', () => qoe.asked())
  on('playing', () => qoe.playing())
  on('waiting', () => {
    if (!v.seeking) qoe.stalled()
  })
  for (const type of ['pause', 'ended', 'seeking']) on(type, () => qoe.paused())
}

/**
 * Attaches a playback session to a <video>: picks the ladder (AV1 where it decodes smoothly,
 * else H.264), loads hls.js lazily (it stays out of every route's first JS), starts at a rung
 * the network hints allow and fetches its first segment straight away, caps renditions to the
 * data mode, and recovers from network drops and media errors. Every request carries the
 * session's latest media token (D-075); a refused one renews it and carries on where it was.
 * Only when the session itself is gone does onExpired ask the page to start a new one.
 */
export function useStream(
  videoRef: RefObject<HTMLVideoElement | null>,
  session: PlaybackSession,
  live: LiveSession,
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
  // The session's own parts, stable for its life: a renewed token must not re-attach the stream.
  const { tokens, qoe, refresh, expiresAt } = live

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

    const expired = () => Date.now() >= expiresAt()
    watchExperience(video, qoe, signal)

    async function attach(v: HTMLVideoElement) {
      // The ladder check and the hls.js download run side by side: both sit before the first
      // byte of video, the slowest part of startup on mobile data.
      const [source, { default: HlsClass }] = await Promise.all([
        pickSource(session.sources),
        import('hls.js'),
      ])
      if (signal.aborted) return
      qoe.setCodec(source.codec)

      if (HlsClass.isSupported()) {
        const Base = HlsClass.DefaultConfig.loader
        // Every playlist, segment and key request goes out with the latest token. A request the
        // edge refuses (401/403: the token ran out, say after a sleep) renews the token with a
        // heartbeat and is sent once more, so hls.js never sees the refusal: no rendition
        // switch, no stall beyond the round trip, no new session.
        class TokenLoader extends Base {
          private readonly hlsConfig: HlsConfig
          private again: InstanceType<typeof Base> | null = null

          constructor(config: HlsConfig) {
            super(config)
            this.hlsConfig = config
          }

          override load(
            context: LoaderContext,
            config: LoaderConfiguration,
            callbacks: LoaderCallbacks<LoaderContext>,
          ) {
            context.url = withToken(context.url, tokens.current)
            super.load(context, config, {
              ...callbacks,
              onError: (error, ctx, details, stats) => {
                if (error.code !== 401 && error.code !== 403) {
                  callbacks.onError(error, ctx, details, stats)
                  return
                }
                void refresh().then((ok) => {
                  // hls.js gave up on this request meanwhile (seek, rendition switch, teardown).
                  if (this.stats.aborted || signal.aborted) return
                  if (!ok) {
                    callbacks.onError(error, ctx, details, stats)
                    return
                  }
                  const again = (this.again = new Base(this.hlsConfig))
                  again.load({ ...context, url: withToken(context.url, tokens.current) }, config, {
                    ...callbacks,
                    // hls.js reads the first loader's stats (bandwidth estimate): give it the
                    // retry's.
                    onSuccess: (response, retryStats, c, n) => {
                      Object.assign(this.stats, retryStats)
                      callbacks.onSuccess(response, this.stats, c, n)
                    },
                  })
                })
              },
            })
          }

          override abort() {
            this.again?.abort()
            super.abort()
          }

          override destroy() {
            this.again?.destroy()
            this.again = null
            super.destroy()
          }
        }
        const config: Partial<HlsConfig> = {
          startPosition,
          // The first rung from the network hints (spec 7.1): fast connections start sharp,
          // slow ones start at once. hls.js measures from the first segment on.
          abrEwmaDefaultEstimate: startEstimate(networkHints()),
          // The first segment loads with the playlists, before the video element is ready.
          startFragPrefetch: true,
          capLevelToPlayerSize: true,
          maxBufferLength: 30,
          backBufferLength: 30,
          loader: TokenLoader,
          // Demux and remux in a worker, off the main thread (D-077).
          workerPath: hlsWorkerPath(HlsClass.version),
        }
        const hls = new HlsClass(config)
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
          const level = hls.levels[data.level]
          qoe.rendition(level?.height ?? null, level?.averageBitrate || level?.bitrate || 0)
          update({ playingHeight: level?.height ?? null })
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
        let renewing = false
        hls.on(HlsClass.Events.ERROR, (_e, data: ErrorData) => {
          qoe.error(v.currentTime, data.details, data.fatal)
          if (!data.fatal) return
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR) {
            const code = data.response?.code ?? 0
            if (code === 401 || code === 403 || expired()) {
              // The token ran out (heartbeats missed while offline): renew it and carry on
              // from the same place, without reloading the stream.
              if (renewing) return
              renewing = true
              void (async () => {
                await whenOnline(signal)
                const ok = await refresh()
                renewing = false
                if (signal.aborted) return
                if (ok) hls.startLoad(v.currentTime)
                else expire(v.currentTime)
              })()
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
          // Safari's own HLS cannot swap tokens mid-film: its session is started with a token
          // for the whole film (engine "native", D-075).
          v.src = withToken(h264.url, tokens.current)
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
  }, [session, tokens, qoe, refresh, expiresAt, attempt, videoRef])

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
