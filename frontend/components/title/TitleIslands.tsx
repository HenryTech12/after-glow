'use client'

import Link from 'next/link'
import { type ReactNode, Suspense, lazy, useEffect, useId, useState } from 'react'

import { ReviewsLoading, SimilarLoading } from '@/components/title/title-frames'
import { DeferredSection } from '@/components/ui/DeferredSection'
import { Icon } from '@/components/ui/Icon'
import type { TitleDetail } from '@/lib/api/types'
import { formatRelease, watchHref } from '@/lib/catalogue'
import { resumeTarget } from '@/lib/player/resume'
import { timeLeft } from '@/lib/player/time'
import { progressFor, rehydrateProgress, useProgress } from '@/lib/store/progress'
import { useWatchlist } from '@/lib/store/watchlist'
import { afterLoadIdle } from '@/lib/afterLoad'
import { FEATURES } from '@/lib/features'
import { SectionHeading } from './SectionHeading'

// Food ordering (P5): the button, pill and sheet load only when food is on.
const FoodLauncher = lazy(() => import('@/components/food/FoodLauncher'))

// The title view's client islands (D-060): everything here responds to the viewer.

function useTitleProgress(titleId: string) {
  useEffect(rehydrateProgress, [])
  return useProgress((s) => s.entries.find((e) => e.title_id === titleId))
}

export function TitleActions({ title }: { title: TitleDetail }) {
  const entry = useTitleProgress(title.id)
  const resume = resumeTarget(title, entry)
  const inList = useWatchlist((s) => s.items.some((e) => e.id === title.id))
  const toggle = useWatchlist((s) => s.toggle)
  const [shareNote, setShareNote] = useState('')

  const share = async () => {
    const url = `${window.location.origin}/title/${title.slug}`
    try {
      if (navigator.share) {
        await navigator.share({ title: title.title, text: title.tagline, url })
        return
      }
      await navigator.clipboard.writeText(url)
      setShareNote('Link copied')
    } catch (err) {
      // A dismissed share sheet is not an error worth showing.
      if (err instanceof DOMException && err.name === 'AbortError') return
      setShareNote('Could not share, copy the address bar instead')
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex flex-col gap-1.5">
        <Link
          href={resume?.href ?? watchHref(title)}
          className="bg-accent text-text inline-flex min-h-12 items-center gap-2 rounded-full px-7 font-semibold hover:brightness-110"
        >
          <Icon name="play" className="size-5" />
          {resume?.label ?? 'Play'}
        </Link>
        {resume && resume.progress > 0 && (
          <div className="flex items-center gap-2 px-1" data-testid="resume-progress">
            <div
              role="progressbar"
              aria-label="Watched"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(resume.progress * 100)}
              className="h-1 w-20 overflow-hidden rounded-full bg-white/20"
            >
              <div className="bg-accent h-full" style={{ width: `${resume.progress * 100}%` }} />
            </div>
            <span className="text-muted text-xs">{timeLeft(resume.remaining_sec)}</span>
          </div>
        )}
      </div>
      {resume && (
        <Link
          href={`${resume.episode ? `${watchHref(title)}?episode=${encodeURIComponent(resume.episode.id)}&` : `${watchHref(title)}?`}t=0`}
          className="text-text-2 hover:text-text inline-flex min-h-12 items-center rounded-full px-3 text-sm font-medium underline-offset-4 hover:underline"
        >
          Start over
        </Link>
      )}
      <button
        type="button"
        onClick={() => toggle(title.id)}
        aria-pressed={inList}
        className="bg-surface-2 text-text border-border inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-medium hover:bg-white/10"
      >
        <Icon name={inList ? 'check' : 'plus'} className="size-5" />
        {inList ? 'In My list' : 'My list'}
      </button>
      <Link
        href={`/parties?start=${encodeURIComponent(title.slug)}`}
        className="bg-surface-2 text-text border-border inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-medium hover:bg-white/10"
      >
        <Icon name="party" className="size-5" />
        Watch party
      </Link>
      {FEATURES.downloads && title.downloads_allowed && (
        <Link
          href={`/offline?add=${encodeURIComponent(title.slug)}`}
          className="bg-surface-2 text-text border-border inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-medium hover:bg-white/10"
        >
          <Icon name="download" className="size-5" />
          Download
        </Link>
      )}
      <button
        type="button"
        onClick={share}
        className="bg-surface-2 text-text border-border inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-medium hover:bg-white/10"
      >
        <Icon name="share" className="size-5" />
        Share
      </button>
      {FEATURES.food && (
        <Suspense fallback={null}>
          <FoodLauncher titleId={title.id} variant="page" />
        </Suspense>
      )}
      <p role="status" className="text-muted text-sm">
        {shareNote}
      </p>
    </div>
  )
}

export function Episodes({ title }: { title: TitleDetail }) {
  const entry = useTitleProgress(title.id)
  const [season, setSeason] = useState(entry?.episode?.season ?? 1)
  const selectId = useId()
  const current = title.seasons.find((s) => s.number === season) ?? title.seasons[0]
  if (!current) return null
  return (
    <section aria-labelledby="episodes-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <SectionHeading id="episodes-heading">Episodes</SectionHeading>
        {title.seasons.length > 1 ? (
          <div className="flex items-center gap-2">
            <label htmlFor={selectId} className="sr-only">
              Season
            </label>
            <select
              id={selectId}
              value={season}
              onChange={(e) => setSeason(Number(e.target.value))}
              className="bg-surface-2 border-border text-text min-h-11 rounded-full border px-4"
            >
              {title.seasons.map((s) => (
                <option key={s.number} value={s.number}>
                  Season {s.number} ({s.year})
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="text-muted text-sm">Season 1</p>
        )}
      </div>
      <ol className="flex flex-col gap-1">
        {current.episodes.map((ep) => {
          if (ep.releases_at) {
            // Scheduled (D-079): listed with its date, not playable yet.
            return (
              <li
                key={ep.id}
                className="flex min-h-14 items-center gap-4 rounded-[var(--radius-md)] px-3 py-2"
              >
                <span className="text-muted w-6 text-right text-sm tabular-nums">{ep.number}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-text-2 truncate font-medium">{ep.title}</span>
                  <span className="text-gold-text text-sm">
                    Coming{' '}
                    <time dateTime={ep.releases_at} suppressHydrationWarning>
                      {formatRelease(ep.releases_at)}
                    </time>
                  </span>
                </span>
                <span className="text-muted text-sm whitespace-nowrap">{ep.runtime_min} min</span>
              </li>
            )
          }
          const p = entry ? progressFor([entry], title.id, ep.id) : undefined
          const watched = p ? (p.finished ? 1 : p.position_sec / Math.max(1, p.duration_sec)) : 0
          return (
            <li key={ep.id}>
              <Link
                href={`${watchHref(title)}?episode=${ep.id}`}
                className="hover:bg-surface-2 focus-visible:bg-surface-2 flex min-h-14 items-center gap-4 rounded-[var(--radius-md)] px-3 py-2"
              >
                <span className="text-muted w-6 text-right text-sm tabular-nums">{ep.number}</span>
                {ep.still ? (
                  // The episode's still (D-104): resized WebP from the media edge, sized to
                  // reserve its space; a plain img, as next/image would fetch it again.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={ep.still}
                    srcSet={ep.still_srcset ?? undefined}
                    sizes="(min-width: 640px) 144px, 112px"
                    alt=""
                    width={144}
                    height={81}
                    loading="lazy"
                    decoding="async"
                    className="bg-surface-2 aspect-video w-28 shrink-0 rounded-[var(--radius-sm)] object-cover sm:w-36"
                  />
                ) : null}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-text truncate font-medium">{ep.title}</span>
                  <span className="text-muted truncate text-sm">{ep.synopsis}</span>
                  {watched > 0 && (
                    <span
                      role="progressbar"
                      aria-label={p?.finished ? 'Watched' : 'In progress'}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(watched * 100)}
                      className="mt-1.5 h-1 w-full max-w-48 overflow-hidden rounded-full bg-white/15"
                    >
                      <span
                        className="bg-accent block h-full"
                        style={{ width: `${watched * 100}%` }}
                      />
                    </span>
                  )}
                </span>
                <span className="text-muted text-sm whitespace-nowrap">{ep.runtime_min} min</span>
                <span className="sr-only">Play episode {ep.number}</span>
              </Link>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// Below the fold, and the only parts that fetch (the session, the API client, TanStack Query)
// or animate (title cards): they load as they near the viewport, so the title's first load
// carries none of it (D-052, D-060). Reviews and More like this share one module.
const TitleCircle = lazy(() => import('@/components/circles/TitleCircle'))
const TitleRating = lazy(() => import('@/components/community/TitleRating'))
const Reviews = lazy(() => import('./TitleExtras').then((mod) => ({ default: mod.Reviews })))
// Premieres and the free tier's banner (P2): only after load, never in the first load.
const loadBilling = () => import('@/components/billing/TitleBilling')
const PremiereCta = lazy(() => loadBilling().then((m) => ({ default: m.PremiereCta })))
const AdBanner = lazy(() => loadBilling().then((m) => ({ default: m.AdBanner })))
// Piracy reports (P4): the button and its form load with the sections below the fold.
const ReportCopy = lazy(() => import('@/components/protection/ReportCopy'))
const MoreLikeThis = lazy(() =>
  import('./TitleExtras').then((mod) => ({ default: mod.MoreLikeThis })),
)

function Deferred({ placeholder, children }: { placeholder: ReactNode; children: ReactNode }) {
  return (
    <DeferredSection placeholder={placeholder}>
      <Suspense fallback={placeholder}>{children}</Suspense>
    </DeferredSection>
  )
}

/** The sections below the fold: each loads as it nears the viewport. */
export function TitleDeferredSections({ title }: { title: TitleDetail }) {
  return (
    <>
      <Deferred placeholder={<div className="min-h-32" aria-hidden />}>
        <TitleCircle title={title} />
      </Deferred>
      {FEATURES.reviews && (
        <>
          <Deferred placeholder={<div className="min-h-32" aria-hidden />}>
            <TitleRating title={title} />
          </Deferred>
          <Deferred placeholder={<ReviewsLoading title={title} />}>
            <Reviews title={title} />
          </Deferred>
        </>
      )}
      <Deferred placeholder={<SimilarLoading />}>
        <MoreLikeThis title={title} />
      </Deferred>
      <Deferred placeholder={<div className="min-h-8" aria-hidden />}>
        <AdBanner slot="title" />
      </Deferred>
      <Deferred placeholder={<div className="min-h-11" aria-hidden />}>
        <ReportCopy title={title} />
      </Deferred>
    </>
  )
}

/** A premiere's ticket (D-112), once the page has loaded: nothing at all for most titles. */
export function TitlePremiere({ title }: { title: TitleDetail }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    void afterLoadIdle().then(() => live && setReady(true))
    return () => {
      live = false
    }
  }, [])
  if (!ready) return null
  return (
    <Suspense fallback={null}>
      <PremiereCta title={title} />
    </Suspense>
  )
}
