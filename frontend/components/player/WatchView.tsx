'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { ApiError, api } from '@/lib/api/client'
import type { PlaybackSession, TitleDetail } from '@/lib/api/types'
import { titleHref } from '@/lib/catalogue'
import { useOnlineStatus } from '@/lib/hooks/useOnlineStatus'
import {
  episodeLabel,
  progressFor,
  rehydrateProgress,
  resumeFrom,
  useProgress,
} from '@/lib/store/progress'
import { rehydrateSettings } from '@/lib/store/settings'

import { Player } from './Player'
import { PlayerIcon } from './PlayerIcon'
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

function FullScreenState({ backHref, children }: { backHref: string; children: React.ReactNode }) {
  return (
    <div className="relative grid min-h-dvh place-items-center bg-black px-6 text-center">
      <Link
        href={backHref}
        aria-label="Back"
        title="Back"
        className="focus-visible:outline-accent absolute top-[max(0.75rem,env(safe-area-inset-top))] left-3 grid size-11 place-items-center rounded-full hover:bg-white/15"
      >
        <PlayerIcon name="back" />
      </Link>
      <div className="flex max-w-md flex-col items-center gap-4">{children}</div>
    </div>
  )
}

/** Authorizes playback, resumes from the saved position and records progress on the device. */
export function WatchView({ title, episodeParam, startParam }: WatchViewProps) {
  const router = useRouter()
  const online = useOnlineStatus()
  const initialPlan = usePlan(title, episodeParam, startParam)
  // After re-authorization playback resumes where it stopped, not where the page opened.
  const [resumeAt, setResumeAt] = useState<number | null>(null)
  const plan = initialPlan && { ...initialPlan, startAt: resumeAt ?? initialPlan.startAt }
  const episodeId = initialPlan?.episodeId ?? null
  const [session, setSession] = useState<PlaybackSession | null>(null)
  const [error, setError] = useState<ApiError | Error | null>(null)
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
      .playback(title.id, episodeId, ac.signal)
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

  const onExpired = useCallback((position: number) => {
    setResumeAt(position)
    setAttempt((n) => n + 1)
  }, [])

  const next = session?.next_episode ?? null
  const onNext = useCallback(() => {
    if (next) router.replace(`/watch/${title.slug}?episode=${encodeURIComponent(next.id)}`)
  }, [next, router, title.slug])

  if (error) {
    const here = `/watch/${title.slug}${episodeId ? `?episode=${encodeURIComponent(episodeId)}` : ''}`
    const back = `?next=${encodeURIComponent(here)}`
    const primary =
      'bg-accent hover:bg-accent-hover inline-flex min-h-12 items-center rounded-full px-6 font-semibold'
    const secondary =
      'border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10'
    if (error instanceof ApiError && error.code === 'GUEST_NOT_ALLOWED') {
      return (
        <FullScreenState backHref={backHref}>
          <span className="orb-dot size-14" aria-hidden="true" />
          <h1 className="font-display text-2xl font-semibold text-balance">
            Create a free account to watch {title.title}
          </h1>
          <p className="text-text-2">
            Guests can play titles marked Free to watch. Your watchlist and progress on this device
            come with you when you sign up.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link href={`/signup${back}`} className={primary}>
              Create free account
            </Link>
            <Link href={`/login${back}`} className={secondary}>
              Sign in
            </Link>
          </div>
          <Link
            href={backHref}
            className="text-text-2 hover:text-text text-sm underline-offset-4 hover:underline"
          >
            Back to {title.title}
          </Link>
        </FullScreenState>
      )
    }
    if (error instanceof ApiError && error.code === 'PROFILE_REQUIRED') {
      return (
        <FullScreenState backHref={backHref}>
          <h1 className="font-display text-2xl font-semibold text-balance">Who’s watching?</h1>
          <p className="text-text-2">Choose a profile to watch {title.title}.</p>
          <Link href={`/profiles${back}`} className={primary}>
            Choose a profile
          </Link>
        </FullScreenState>
      )
    }
    if (error instanceof ApiError && error.code === 'AGE_RESTRICTED') {
      return (
        <FullScreenState backHref={backHref}>
          <h1 className="font-display text-2xl font-semibold text-balance">
            Not available on this profile
          </h1>
          <p className="text-text-2">
            {title.title} is rated {title.age_rating}, above this profile’s age limit.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link href={`/profiles${back}`} className={primary}>
              Switch profile
            </Link>
            <Link href="/home" className={secondary}>
              Back to Home
            </Link>
          </div>
        </FullScreenState>
      )
    }
    const notFound = error instanceof ApiError && error.status === 404
    return (
      <FullScreenState backHref={backHref}>
        <h1 role="alert" className="text-2xl font-semibold text-balance">
          {notFound
            ? 'We could not find that episode'
            : online
              ? 'We could not start playback'
              : 'You are offline'}
        </h1>
        <p className="text-text-2">
          {notFound
            ? 'It may have been removed. Pick another from the title page.'
            : online
              ? 'Something went wrong on our side. Your place is saved.'
              : 'Reconnect and try again. Your place is saved.'}
        </p>
        {!notFound && (
          <button
            type="button"
            onClick={retry}
            className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold"
          >
            Retry
          </button>
        )}
      </FullScreenState>
    )
  }

  if (!session || !plan) {
    return (
      <div className="grid h-dvh place-items-center bg-black" aria-busy="true">
        <span className="sr-only" role="status">
          Loading {title.title}
        </span>
        <span
          aria-hidden="true"
          className="border-accent size-14 animate-spin rounded-full border-4 border-t-transparent motion-reduce:animate-none"
        />
      </div>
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
      onNext={next ? onNext : null}
      extraControls={social.controls}
      overlay={social.overlay}
    />
  )
}
