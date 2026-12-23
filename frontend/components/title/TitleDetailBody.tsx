'use client'

import Link from 'next/link'
import { type ReactNode, Suspense, lazy, useEffect, useId, useState } from 'react'

import { ReviewsLoading, SimilarLoading } from '@/components/title/title-frames'
import { TitleTrailer } from '@/components/title/TitleTrailer'
import { DeferredSection } from '@/components/ui/DeferredSection'
import { Icon } from '@/components/ui/Icon'
import type { ReactionPeak, TitleDetail } from '@/lib/api/types'
import { formatRuntime, watchHref } from '@/lib/catalogue'
import { languageName } from '@/lib/languages'
import { resumeTarget } from '@/lib/player/resume'
import { timeLeft } from '@/lib/player/time'
import { progressFor, rehydrateProgress, useProgress } from '@/lib/store/progress'
import { useWatchlist } from '@/lib/store/watchlist'

const PEAK_LABEL: Record<ReactionPeak['kind'], string> = {
  gasp: 'People gasped',
  laugh: 'People laughed',
  cry: 'People cried',
  cheer: 'People cheered',
}

export function TitleBadges({ title }: { title: TitleDetail }) {
  const length =
    title.kind === 'series'
      ? `${title.seasons.length} season${title.seasons.length === 1 ? '' : 's'}`
      : formatRuntime(title.runtime_min)
  const items = [
    String(title.year),
    ...title.genres.map((g) => g.name),
    length,
    title.age_rating === 'All' ? 'All ages' : title.age_rating,
    title.quality,
  ]
  return (
    <ul aria-label="Details" className="flex flex-wrap items-center gap-2 text-sm">
      {items.map((item) => (
        <li key={item} className="border-border text-text-2 rounded-full border px-3 py-1">
          {item}
        </li>
      ))}
      <li className="border-border text-text-2 rounded-full border px-3 py-1">
        <abbr title="Closed captions" className="no-underline">
          CC
        </abbr>{' '}
        {title.subtitle_languages.length} languages
        {title.auto_translate ? ' + auto-translate' : ''}
      </li>
    </ul>
  )
}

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
      {title.downloads_allowed && (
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
      <p role="status" className="text-muted text-sm">
        {shareNote}
      </p>
    </div>
  )
}

/** Spoiler-free "where people reacted" bar: intensity only, no scene descriptions. */
export function ReactionHeat({ title }: { title: TitleDetail }) {
  const max = Math.max(...title.reaction_heat, 0.01)
  return (
    <section aria-labelledby="heat-heading" className="flex flex-col gap-2">
      <h3 id="heat-heading" className="text-text text-base font-semibold">
        Where people reacted
      </h3>
      <div
        className="flex h-12 items-end gap-px"
        role="img"
        aria-label={`Reaction intensity across the ${title.kind === 'series' ? 'first episode' : 'film'}. ${title.reaction_peaks
          .map((p) => `${PEAK_LABEL[p.kind]} about ${Math.round(p.at * 100)}% in`)
          .join('. ')}.`}
      >
        {title.reaction_heat.map((v, i) => (
          <span
            key={i}
            className="bg-accent flex-1 rounded-t-sm"
            style={{ height: `${Math.max(6, (v / max) * 100)}%`, opacity: 0.35 + (v / max) * 0.65 }}
          />
        ))}
      </div>
      <ul className="text-muted flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-hidden="true">
        {title.reaction_peaks.map((p, i) => (
          <li key={i}>
            {PEAK_LABEL[p.kind]} · {Math.round(p.at * 100)}%
          </li>
        ))}
      </ul>
    </section>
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
        <h3 id="episodes-heading" className="text-text text-base font-semibold">
          Episodes
        </h3>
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
          const p = entry ? progressFor([entry], title.id, ep.id) : undefined
          const watched = p ? (p.finished ? 1 : p.position_sec / Math.max(1, p.duration_sec)) : 0
          return (
            <li key={ep.id}>
              <Link
                href={`${watchHref(title)}?episode=${ep.id}`}
                className="hover:bg-surface-2 focus-visible:bg-surface-2 flex min-h-14 items-center gap-4 rounded-[var(--radius-md)] px-3 py-2"
              >
                <span className="text-muted w-6 text-right text-sm tabular-nums">{ep.number}</span>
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

export function Credits({ title }: { title: TitleDetail }) {
  return (
    <section aria-labelledby="credits-heading" className="flex flex-col gap-2">
      <h3 id="credits-heading" className="text-text text-base font-semibold">
        Cast and crew
      </h3>
      <ul className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {[...title.cast, ...title.crew].map((c) => (
          <li key={`${c.person.slug}-${c.role}`} className="flex justify-between gap-3">
            <Link
              href={`/search?q=${encodeURIComponent(c.person.name)}`}
              className="text-text hover:underline"
            >
              {c.person.name}
            </Link>
            <span className="text-muted text-right">{c.role}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function Availability({ title }: { title: TitleDetail }) {
  const audio = title.audio_languages.map(languageName).join(', ')
  const subs = title.subtitle_languages.map(languageName).join(', ')
  return (
    <section
      aria-labelledby="availability-heading"
      className="text-muted flex flex-col gap-1 text-sm"
    >
      <h3 id="availability-heading" className="text-text text-base font-semibold">
        Availability
      </h3>
      <p>{title.availability.regions}.</p>
      <p>Audio: {audio}.</p>
      <p>Subtitles: {subs}. More languages can be auto-translated on request.</p>
      <p>
        {title.availability.downloads ? 'Downloads allowed.' : 'Not available to download.'}{' '}
        {title.availability.clips ? 'Clips allowed.' : 'Clips not allowed.'}
        {title.guest_playback_allowed ? ' Free to watch without an account.' : ''}
      </p>
    </section>
  )
}

const TitleCircle = lazy(() => import('@/components/circles/TitleCircle'))
const TitleRating = lazy(() => import('@/components/community/TitleRating'))
// Below the fold, and the only parts that fetch (TanStack Query) or animate (title cards): they
// load as they near the viewport, so the title's first load carries neither (D-052). One module
// holds both, so it downloads once.
const Reviews = lazy(() => import('./TitleExtras').then((mod) => ({ default: mod.Reviews })))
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

/** Everything below the title: shared by the detail modal and the full title page. */
export function TitleDetailBody({ title }: { title: TitleDetail }) {
  return (
    <div className="flex flex-col gap-6">
      <p className="text-gold-text text-sm italic">{title.tagline}</p>
      <TitleBadges title={title} />
      <TitleActions title={title} />
      <p className="text-text-2 max-w-prose leading-relaxed">{title.synopsis}</p>
      <TitleTrailer title={title} />
      {title.kind === 'series' ? <Episodes title={title} /> : null}
      <ReactionHeat title={title} />
      <Credits title={title} />
      <Suspense fallback={null}>
        <TitleCircle title={title} />
      </Suspense>
      <Suspense fallback={null}>
        <TitleRating title={title} />
      </Suspense>
      <Deferred placeholder={<ReviewsLoading title={title} />}>
        <Reviews title={title} />
      </Deferred>
      <Deferred placeholder={<SimilarLoading />}>
        <MoreLikeThis title={title} />
      </Deferred>
      <Availability title={title} />
    </div>
  )
}
