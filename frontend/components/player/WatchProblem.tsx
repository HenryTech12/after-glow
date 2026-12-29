'use client'

import Link from 'next/link'

import { ApiError } from '@/lib/api/client'
import type { TitleDetail } from '@/lib/api/types'
import { formatRelease } from '@/lib/catalogue'

import { PlayerIcon } from './PlayerIcon'

// The screens /watch shows when it cannot play: sign up to watch, choose a profile, a refusal
// (region, screens, DRM, email, not ready), the age limit, or an error. Lazy (D-078): none of
// this is part of the first frame.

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

/** Messages for refusals the page shows in full (the code names which rule said no). */
const REFUSALS: Record<string, { heading: string; body: string }> = {
  STREAM_LIMIT: { heading: 'Too many screens', body: '' },
  TITLE_NOT_AVAILABLE_IN_REGION: {
    heading: 'Not available where you are',
    body: 'This title’s licence does not cover your country.',
  },
  DRM_REQUIRED: { heading: 'Not on the web yet', body: '' },
  EMAIL_NOT_VERIFIED: {
    heading: 'Confirm your email to watch',
    body: 'Open the link we sent you, then come back here.',
  },
  // Premieres (D-112): the title page sells the ticket.
  PREMIERE_TICKET_REQUIRED: {
    heading: 'This title is premiering',
    body: 'A premiere ticket lets you watch it now. Get one on the title’s page.',
  },
  PREMIERE_NOT_STARTED: { heading: 'The premiere hasn’t opened yet', body: '' },
  VIDEO_NOT_READY: {
    heading: 'Not ready to play yet',
    body: 'The video is still being prepared. Try again in a little while.',
  },
}

export function WatchProblem({
  error,
  title,
  episodeId,
  backHref,
  online,
  onRetry: retry,
}: {
  error: Error
  title: TitleDetail
  episodeId: string | null
  backHref: string
  online: boolean
  onRetry: () => void
}) {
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
  if (error instanceof ApiError && error.code === 'EPISODE_NOT_RELEASED') {
    // Scheduled (D-079): says when, and leads back to the episodes that are out.
    const at = (error.details as { releases_at?: string } | undefined)?.releases_at
    return (
      <FullScreenState backHref={backHref}>
        <div role="alert" className="flex flex-col items-center gap-4">
          <h1 className="font-display text-2xl font-semibold text-balance">Not out yet</h1>
          <p className="text-text-2">
            {at ? (
              <>
                This episode comes out{' '}
                <time dateTime={at} className="text-gold-text">
                  {formatRelease(at)}
                </time>
                .
              </>
            ) : (
              error.message
            )}
          </p>
        </div>
        <Link href={backHref} className={primary}>
          See the episodes that are out
        </Link>
      </FullScreenState>
    )
  }
  const refusal = error instanceof ApiError ? REFUSALS[error.code] : undefined
  if (refusal && error instanceof ApiError) {
    return (
      <FullScreenState backHref={backHref}>
        {/* Announced as it appears; the title stays a heading. */}
        <div role="alert" className="flex flex-col items-center gap-4">
          <h1 className="font-display text-2xl font-semibold text-balance">{refusal.heading}</h1>
          <p className="text-text-2">{refusal.body || error.message}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {(error.code === 'STREAM_LIMIT' || error.code === 'VIDEO_NOT_READY') && (
            <button type="button" onClick={retry} className={primary}>
              Try again
            </button>
          )}
          <Link href={backHref} className={secondary}>
            Back to {title.title}
          </Link>
        </div>
      </FullScreenState>
    )
  }
  if (error instanceof ApiError && error.code === 'TITLE_AGE_RESTRICTED') {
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
      <div role="alert" className="flex flex-col items-center gap-4">
        <h1 className="text-2xl font-semibold text-balance">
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
      </div>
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
