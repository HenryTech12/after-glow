'use client'

import Link from 'next/link'

import type { PlaybackSession } from '@/lib/api/types'

import { PlayerIcon } from './PlayerIcon'

// Player screens that are never part of the first frame (D-078): the next-episode card, the
// end of the film, a stopped stream (another screen took the slot, a refusal mid-film) and a
// stream that failed. Loaded after the page has loaded (Player preloads this chunk), so they
// still appear offline.

const primary = 'bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold'
const secondary =
  'border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10'

export function NextEpisodeCard({
  next,
  autoplay,
  playing,
  remaining,
  onPlay,
  onDismiss,
}: {
  next: NonNullable<PlaybackSession['next_episode']>
  autoplay: boolean
  playing: boolean
  remaining: number
  onPlay: () => void
  onDismiss: () => void
}) {
  return (
    <section
      aria-label="Next episode"
      className="bg-surface/95 border-border absolute right-4 bottom-32 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border p-4 shadow-2xl backdrop-blur sm:right-8"
    >
      <p className="text-muted text-xs font-semibold tracking-wide uppercase">Next episode</p>
      <p className="mt-1 font-semibold">
        S{next.season}:E{next.number} · {next.title}
      </p>
      <p className="text-text-2 mt-1 text-sm" aria-live="polite">
        {!autoplay
          ? 'Autoplay is off'
          : playing
            ? `Playing in ${Math.max(0, remaining)} s`
            : 'Paused'}
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={onPlay}
          className="bg-accent hover:bg-accent-hover min-h-11 flex-1 rounded-full px-4 text-sm font-semibold"
        >
          Play now
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="border-border min-h-11 rounded-full border px-4 text-sm font-medium hover:bg-white/10"
        >
          Watch credits
        </button>
      </div>
    </section>
  )
}

export function EndedScreen({
  heading,
  onReplay,
  onBack,
  backHref,
}: {
  heading: string
  onReplay: () => void
  onBack?: () => void
  backHref: string
}) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/70">
      <div className="flex flex-col items-center gap-4 px-6 text-center">
        <p className="font-display text-2xl font-semibold">{heading}</p>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={onReplay}
            className={`${primary} inline-flex items-center gap-2`}
          >
            <PlayerIcon name="replay" className="size-5" />
            Watch again
          </button>
          {onBack ? (
            <button type="button" onClick={onBack} className={secondary}>
              Back to downloads
            </button>
          ) : (
            <Link href={backHref} className={secondary}>
              Back to title
            </Link>
          )}
        </div>
      </div>
    </div>
  )
}

export function StoppedScreen({
  code,
  message,
  onRetry,
  backHref,
}: {
  code: string
  message: string
  onRetry: () => void
  backHref: string
}) {
  return (
    <div role="alert" className="absolute inset-0 grid place-items-center bg-black/85">
      <div className="flex max-w-md flex-col items-center gap-4 px-6 text-center">
        <p className="text-xl font-semibold">
          {code === 'STREAM_LIMIT' ? 'Too many screens' : 'Playback stopped'}
        </p>
        <p className="text-text-2">{message}</p>
        <div className="flex flex-wrap justify-center gap-3">
          {code === 'STREAM_LIMIT' && (
            <button type="button" onClick={onRetry} className={primary}>
              Try again
            </button>
          )}
          <Link href={backHref} className={secondary}>
            Back
          </Link>
        </div>
      </div>
    </div>
  )
}

export function FailedScreen({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="absolute inset-0 grid place-items-center bg-black/80">
      <div className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
        <p className="text-xl font-semibold">Playback stopped</p>
        <p className="text-text-2">
          {typeof navigator !== 'undefined' && !navigator.onLine
            ? 'You are offline. We will pick up where you stopped once you reconnect.'
            : 'We could not load the video. Your place is saved.'}
        </p>
        <button type="button" onClick={onRetry} className={primary}>
          Retry
        </button>
      </div>
    </div>
  )
}
