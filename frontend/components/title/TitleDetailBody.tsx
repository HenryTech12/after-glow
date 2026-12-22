'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, useState } from 'react'

import { QueryProvider } from '@/components/providers/QueryProvider'
import { TitleCard } from '@/components/catalogue/TitleCard'
import { Icon } from '@/components/ui/Icon'
import { Skeleton } from '@/components/ui/Skeleton'
import { ErrorState } from '@/components/ui/States'
import { api } from '@/lib/api/client'
import { qk } from '@/lib/api/query'
import type { ReactionPeak, Review, TitleDetail } from '@/lib/api/types'
import { formatRuntime, watchHref } from '@/lib/catalogue'
import { languageName } from '@/lib/languages'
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

export function TitleActions({ title }: { title: TitleDetail }) {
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
      <Link
        href={watchHref(title)}
        className="bg-accent text-text inline-flex min-h-12 items-center gap-2 rounded-full px-7 font-semibold hover:brightness-110"
      >
        <Icon name="play" className="size-5" />
        Play
      </Link>
      <button
        type="button"
        onClick={() => toggle(title.id)}
        aria-pressed={inList}
        className="bg-surface-2 text-text border-border inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-medium hover:bg-white/10"
      >
        <Icon name={inList ? 'check' : 'plus'} className="size-5" />
        {inList ? 'In My list' : 'My list'}
      </button>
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
  const [season, setSeason] = useState(1)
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
        {current.episodes.map((ep) => (
          <li key={ep.id}>
            <Link
              href={`${watchHref(title)}?episode=${ep.id}`}
              className="hover:bg-surface-2 focus-visible:bg-surface-2 flex min-h-14 items-center gap-4 rounded-[var(--radius-md)] px-3 py-2"
            >
              <span className="text-muted w-6 text-right text-sm tabular-nums">{ep.number}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-text truncate font-medium">{ep.title}</span>
                <span className="text-muted truncate text-sm">{ep.synopsis}</span>
              </span>
              <span className="text-muted text-sm whitespace-nowrap">{ep.runtime_min} min</span>
              <span className="sr-only">Play episode {ep.number}</span>
            </Link>
          </li>
        ))}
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

function Stars({ value }: { value: number }) {
  return (
    <span className="text-gold-text inline-flex" aria-label={`${value} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Icon
          key={i}
          name="star"
          className={`size-4 ${i < value ? 'fill-current' : 'opacity-40'}`}
        />
      ))}
    </span>
  )
}

function ReviewItem({ review }: { review: Review }) {
  const [revealed, setRevealed] = useState(!review.spoiler)
  return (
    <li className="bg-surface-2 flex flex-col gap-2 rounded-[var(--radius-md)] p-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-text font-medium">{review.author}</span>
        <Stars value={review.rating} />
      </div>
      {revealed ? (
        <p className="text-text-2 text-sm">{review.body}</p>
      ) : (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="bg-bg/60 text-muted min-h-11 rounded-[var(--radius-sm)] px-3 text-left text-sm italic"
        >
          This review contains spoilers. Tap to reveal.
        </button>
      )}
      <p className="text-muted text-xs">
        {new Date(review.created_at).toLocaleDateString(undefined, { dateStyle: 'medium' })} ·{' '}
        {review.helpful_count} found this helpful
      </p>
    </li>
  )
}

export function Reviews({ title }: { title: TitleDetail }) {
  const reviews = useQuery({
    queryKey: qk.reviews(title.id),
    queryFn: ({ signal }) => api.reviews(title.id, signal),
  })
  return (
    <section aria-labelledby="reviews-heading" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="reviews-heading" className="text-text text-base font-semibold">
          Ratings and reviews
        </h3>
        <p className="text-muted text-sm">
          <span className="text-text font-semibold">{title.rating.toFixed(1)}</span> / 5 from{' '}
          {title.rating_count.toLocaleString()} ratings
        </p>
      </div>
      {reviews.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : reviews.isError ? (
        <ErrorState title="Reviews didn’t load" onRetry={() => void reviews.refetch()} />
      ) : (
        <ul className="flex flex-col gap-2">
          {reviews.data.items.map((r) => (
            <ReviewItem key={r.id} review={r} />
          ))}
        </ul>
      )}
    </section>
  )
}

export function MoreLikeThis({ title }: { title: TitleDetail }) {
  const similar = useQuery({
    queryKey: qk.similar(title.id),
    queryFn: ({ signal }) => api.similar(title.id, signal),
  })
  return (
    <section aria-labelledby="similar-heading" className="flex flex-col gap-3">
      <h3 id="similar-heading" className="text-text text-base font-semibold">
        More like this
      </h3>
      {similar.isPending ? (
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="aspect-[2/3]" />
          ))}
        </div>
      ) : similar.isError ? (
        <ErrorState title="Suggestions didn’t load" onRetry={() => void similar.refetch()} />
      ) : (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {similar.data.items.slice(0, 8).map((t) => (
            <li key={t.id}>
              <TitleCard
                title={t}
                context={`similar-${title.slug}`}
                sizes="(min-width: 640px) 25vw, 33vw"
              />
            </li>
          ))}
        </ul>
      )}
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

/** Everything below the title: shared by the detail modal and the full title page. */
export function TitleDetailBody({ title }: { title: TitleDetail }) {
  return (
    // Reviews and More like this fetch on the client.
    <QueryProvider>
      <div className="flex flex-col gap-6">
        <p className="text-gold-text text-sm italic">{title.tagline}</p>
        <TitleBadges title={title} />
        <TitleActions title={title} />
        <p className="text-text-2 max-w-prose leading-relaxed">{title.synopsis}</p>
        {title.kind === 'series' ? <Episodes title={title} /> : null}
        <ReactionHeat title={title} />
        <Credits title={title} />
        <Reviews title={title} />
        <MoreLikeThis title={title} />
        <Availability title={title} />
      </div>
    </QueryProvider>
  )
}
