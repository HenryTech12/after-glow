'use client'

import { useRouter } from 'next/navigation'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { preconnect } from 'react-dom'

import { afterLoadIdle } from '@/lib/afterLoad'
import { ApiError, api } from '@/lib/api/client'
import type { PlaybackSession, TitleDetail } from '@/lib/api/types'
import { titleHref } from '@/lib/catalogue'
import { useOnlineStatus } from '@/lib/hooks/useOnlineStatus'
import { nativeHlsOnly } from '@/lib/player/source'
import { useSession } from '@/lib/session'
import {
  episodeLabel,
  progressFor,
  rehydrateProgress,
  resumeFrom,
  useProgress,
} from '@/lib/store/progress'
import { rehydrateSettings } from '@/lib/store/settings'

import { Player } from './Player'
import { usePlayerSocial } from './PlayerSocial'

interface WatchViewProps {
  title: TitleDetail
  /** ?episode= from the URL; otherwise the episode in progress, or the first. */
  episodeParam: string | null
  /** ?t= from the URL (seconds); otherwise the saved position. */
  startParam: number | null
}

interface Plan {
  /** null: the API picks (first episode of a series). */
  episodeId: string | null
  startAt: number
}

// Why the page cannot play (sign up, profile, refusals, errors): never the first frame (D-078).
const loadProblem = () => import('./WatchProblem')
const WatchProblem = lazy(() => loadProblem().then((m) => ({ default: m.WatchProblem })))
// The house pre-roll (D-111): only when a session comes with one.
const Preroll = lazy(() => import('@/components/billing/Preroll'))

const subscribeHydration = (notify: () => void) => useProgress.persist.onFinishHydration(notify)

function usePlan(title: TitleDetail, episodeParam: string | null, startParam: number | null) {
  useEffect(rehydrateProgress, [])
  // Loaded before the session arrives, so the player starts with the default subtitles.
  useEffect(rehydrateSettings, [])
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    () => useProgress.persist.hasHydrated(),
    () => false,
  )
  // Decided once, from the progress saved when the page opened; later saves do not move it.
  return useMemo((): Plan | null => {
    if (!hydrated) return null
    const entries = useProgress.getState().entries
    const entry = entries.find((e) => e.title_id === title.id)
    let episodeId = episodeParam
    if (!episodeId && title.kind === 'series' && entry) {
      // A finished episode hands over to the next one.
      episodeId = (entry.finished ? entry.next_episode?.id : entry.episode?.id) ?? null
    }
    const saved = progressFor(entries, title.id, episodeId)
    return { episodeId, startAt: startParam ?? resumeFrom(saved) }
  }, [hydrated, title, episodeParam, startParam])
}

// The media edge (D-075): its connection is opened while playback is authorised, so the first
// playlist does not wait for a TLS handshake.
const MEDIA_ORIGIN = process.env.NEXT_PUBLIC_MEDIA_URL ?? ''

/** Authorizes playback, resumes from the saved position and records progress on the device. */
export function WatchView({ title, episodeParam, startParam }: WatchViewProps) {
  if (MEDIA_ORIGIN) preconnect(MEDIA_ORIGIN, { crossOrigin: 'anonymous' })
  const router = useRouter()
  const signedIn = useSession().info.user !== null
  const online = useOnlineStatus()
  const initialPlan = usePlan(title, episodeParam, startParam)
  // Fetched after load so the offline message works without the network.
  useEffect(() => {
    void afterLoadIdle()
      .then(loadProblem)
      .catch(() => undefined)
  }, [])
  // After re-authorization playback resumes where it stopped, not where the page opened.
  const [resumeAt, setResumeAt] = useState<number | null>(null)
  const episodeId = initialPlan?.episodeId ?? null
  const [session, setSession] = useState<PlaybackSession | null>(null)
  // Where to start: the URL's ?t=, else where this profile stopped on any device (the server),
  // else this device's own record.
  const serverResume =
    startParam === null && session?.resume_position_sec != null && !session.episode
      ? resumeFrom({ position_sec: session.resume_position_sec, finished: false })
      : null
  const plan = initialPlan && {
    ...initialPlan,
    startAt: resumeAt ?? serverResume ?? initialPlan.startAt,
  }
  const [error, setError] = useState<ApiError | Error | null>(null)
  // The house pre-roll this session came with (D-111), shown once before the film.
  const [adDone, setAdDone] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = () => {
    setError(null)
    setAttempt((n) => n + 1)
  }
  const record = useProgress((s) => s.record)
  const backHref = titleHref(title)
  const social = usePlayerSocial({
    titleId: title.id,
    titleSlug: title.slug,
    episodeId,
    clipsAllowed: title.clips_allowed,
  })

  const ready = initialPlan !== null
  useEffect(() => {
    if (!ready) return
    const ac = new AbortController()
    api
      .playback(title.id, episodeId, ac.signal, nativeHlsOnly() ? 'native' : 'mse')
      .then(setSession)
      .catch((err: unknown) => {
        if (!ac.signal.aborted) setError(err instanceof Error ? err : new Error(String(err)))
      })
    return () => ac.abort()
  }, [ready, title.id, episodeId, attempt])

  const onProgress = useCallback(
    (position: number, duration: number) => {
      if (!session) return
      record({
        title_id: session.title_id,
        slug: session.slug,
        kind: session.kind,
        episode: session.episode,
        next_episode: session.next_episode,
        position_sec: position,
        duration_sec: duration,
        credits_start: session.markers.credits_start,
      })
    },
    [record, session],
  )

  const onSubtitleChoice = useCallback(
    (language: string | null) => {
      if (signedIn) {
        void api.setPlaybackPreferences({ subtitle_language: language ?? 'off' }).catch(() => {})
      }
    },
    [signedIn],
  )

  const onExpired = useCallback((position: number) => {
    setResumeAt(position)
    setAttempt((n) => n + 1)
  }, [])

  const next = session?.next_episode ?? null
  const onNext = useCallback(() => {
    if (next) router.replace(`/watch/${title.slug}?episode=${encodeURIComponent(next.id)}`)
  }, [next, router, title.slug])

  if (error) {
    return (
      <Suspense fallback={null}>
        <WatchProblem
          error={error}
          title={title}
          episodeId={episodeId}
          backHref={backHref}
          online={online}
          onRetry={retry}
        />
      </Suspense>
    )
  }

  if (!session || !plan) {
    // The title's own art where the picture will be while the stream starts, server-rendered so
    // it shows at once instead of a black screen (D-077). A 16:9 frame a little taller than the
    // video's poster, never the whole screen: Chrome treats full-screen images as backgrounds
    // and skips them as the largest paint. Plain markup: /watch has no bundle room.
    const art = `/art/${title.artwork.key}/backdrop`
    return (
      <div className="relative grid h-dvh place-items-center bg-black" aria-busy="true">
        <picture>
          <source
            type="image/avif"
            srcSet={`${art}-640.avif 640w, ${art}-1280.avif 1280w, ${art}-1920.avif 1920w`}
            sizes="100vw"
          />
          <img
            src={`${art}-640.webp`}
            srcSet={`${art}-640.webp 640w, ${art}-1280.webp 1280w, ${art}-1920.webp 1920w`}
            sizes="100vw"
            alt=""
            aria-hidden="true"
            fetchPriority="high"
            className="absolute inset-x-0 top-1/2 h-[calc(56.25vw+1rem)] max-h-full w-full -translate-y-1/2 object-cover opacity-50"
          />
        </picture>
        <span className="sr-only" role="status">
          Loading {title.title}
        </span>
        <span
          aria-hidden="true"
          className="border-accent relative size-14 animate-spin rounded-full border-4 border-t-transparent motion-reduce:animate-none"
        />
      </div>
    )
  }

  if (session.ad && adDone !== session.session_id) {
    const id = session.session_id
    return (
      <Suspense fallback={null}>
        <Preroll ad={session.ad} onDone={() => setAdDone(id)} />
      </Suspense>
    )
  }

  return (
    <Player
      session={session}
      startAt={plan.startAt}
      heading={title.title}
      subheading={
        session.episode ? `${episodeLabel(session.episode)} · ${session.episode.title}` : null
      }
      backHref={backHref}
      onProgress={onProgress}
      onExpired={onExpired}
      onSubtitleChoice={onSubtitleChoice}
      onNext={next ? onNext : null}
      extraControls={social.controls}
      overlay={social.overlay}
      onVideoElement={social.onVideoElement}
    />
  )
}
