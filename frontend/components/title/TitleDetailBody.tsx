import Link from 'next/link'

import type { ReactionPeak, TitleDetail } from '@/lib/api/types'
import { formatRuntime } from '@/lib/catalogue'
import { FEATURES } from '@/lib/features'
import { languageName } from '@/lib/languages'

import { type HeadingLevel, StaticHeading } from './StaticHeading'
import { Episodes, TitleActions, TitleDeferredSections, TitlePremiere } from './TitleIslands'
import { TitleTrailer } from './TitleTrailer'

// Server-rendered where it can be (D-060): the text and lists of the title view are plain HTML,
// and only the parts that respond to the viewer (actions, episodes, trailer, the sections below
// the fold) are client islands, so a direct load hydrates a fraction of the page. The modal, a
// client component, renders the same tree on the client.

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
        {FEATURES.translation && title.auto_translate ? ' + auto-translate' : ''}
      </li>
    </ul>
  )
}

/** Spoiler-free "where people reacted" bar: intensity only, no scene descriptions. */
export function ReactionHeat({ title, level }: { title: TitleDetail; level: HeadingLevel }) {
  // No reactions yet (a new title, or the real API before Movie Circles): no bar to show.
  if (title.reaction_heat.length === 0) return null
  const max = Math.max(...title.reaction_heat, 0.01)
  return (
    <section aria-labelledby="heat-heading" className="flex flex-col gap-2">
      <StaticHeading level={level} id="heat-heading">
        Where people reacted
      </StaticHeading>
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

export function Credits({ title, level }: { title: TitleDetail; level: HeadingLevel }) {
  return (
    <section aria-labelledby="credits-heading" className="flex flex-col gap-2">
      <StaticHeading level={level} id="credits-heading">
        Cast and crew
      </StaticHeading>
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

export function Availability({ title, level }: { title: TitleDetail; level: HeadingLevel }) {
  const audio = title.audio_languages.map(languageName).join(', ')
  const subs = title.subtitle_languages.map(languageName).join(', ')
  return (
    <section
      aria-labelledby="availability-heading"
      className="text-muted flex flex-col gap-1 text-sm"
    >
      <StaticHeading level={level} id="availability-heading">
        Availability
      </StaticHeading>
      <p>{title.availability.regions}.</p>
      <p>Audio: {audio}.</p>
      <p>
        Subtitles: {subs}.
        {FEATURES.translation && ' More languages can be auto-translated on request.'}
      </p>
      <p>
        {FEATURES.downloads &&
          (title.availability.downloads ? 'Downloads allowed. ' : 'Not available to download. ')}
        {FEATURES.clips && (title.availability.clips ? 'Clips allowed.' : 'Clips not allowed.')}
        {title.guest_playback_allowed ? ' Free to watch without an account.' : ''}
      </p>
    </section>
  )
}

// Below the fold, and the only parts that fetch (the session, the API client, TanStack Query)
// or animate (title cards): they load as they near the viewport, so the title's first load
// carries none of it (D-052, D-060). Reviews and More like this share one module.
/** Everything below the title: shared by the detail modal and the full title page. */
export function TitleDetailBody({ title, level }: { title: TitleDetail; level: HeadingLevel }) {
  return (
    <div className="flex flex-col gap-6">
      <p className="text-gold-text text-sm italic">{title.tagline}</p>
      <TitleBadges title={title} />
      <TitleActions title={title} />
      <TitlePremiere title={title} />
      <p className="text-text-2 max-w-prose leading-relaxed">{title.synopsis}</p>
      <TitleTrailer title={title} />
      {title.kind === 'series' ? <Episodes title={title} /> : null}
      <ReactionHeat title={title} level={level} />
      <Credits title={title} level={level} />
      <TitleDeferredSections title={title} />
      <Availability title={title} level={level} />
    </div>
  )
}
