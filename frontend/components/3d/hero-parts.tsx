// Framer-free building blocks of the hero (spec 5.2). The interactive HeroStage and the static
// first-paint HeroStatic both compose these, so they render the same markup and Home can swap
// one for the other without a visible change (D-035).

import { memo } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { formatCount } from '@/components/3d/poster-parts'
import type { ArtSeed, TitleTreatment } from '@/lib/art'

export interface HeroItem {
  seed: ArtSeed
  /** The title's lettering on the poster, worked out on the server (describeArt), so the
   * first paint does not ship the palette table (D-066). */
  treatment: TitleTreatment
  synopsis: string
  tags: readonly string[]
  /** Short badge above the title, e.g. "#1 in Nigeria today". */
  badge?: string
  watchingNow?: number
}

export const HERO_SECTION_CLASS =
  'relative isolate flex min-h-[86svh] items-end overflow-hidden pt-(--nav-height)'
export const HERO_COPY_CLASS = 'col-start-1 row-start-1 flex max-w-2xl flex-col gap-4'

export interface HeroActions {
  onPlay: (seed: ArtSeed) => void
  onMoreInfo: (seed: ArtSeed) => void
  onToggleList: (seed: ArtSeed) => void
  onWatchTogether: (seed: ArtSeed) => void
}

interface HeroCopyProps {
  item: HeroItem
  inList: boolean
  onPlay: (seed: ArtSeed) => void
  onMoreInfo: (seed: ArtSeed) => void
  onToggleList: (seed: ArtSeed) => void
  onWatchTogether: (seed: ArtSeed) => void
}

/**
 * The copy for one slide. HeroStage renders it live for the current slide and as hidden, inert
 * sizers for every slide, all in one grid cell: the cell is always as tall as the tallest
 * slide, so rotating to a longer title never shifts the layout (CLS). Memoised, because the
 * stage re-renders on hover, focus and visibility changes that never touch the copy (TBT).
 */
export const HeroCopy = memo(function HeroCopy({
  item,
  inList,
  onPlay,
  onMoreInfo,
  onToggleList,
  onWatchTogether,
}: HeroCopyProps) {
  return (
    <>
      {item.badge ? (
        <p className="text-gold-text border-gold/40 w-fit rounded-full border bg-black/40 px-3 py-1 text-xs font-semibold tracking-[0.12em] uppercase">
          {item.badge}
        </p>
      ) : null}
      <h2 className="text-5xl leading-[0.95] font-extrabold sm:text-6xl lg:text-7xl">
        {item.seed.title}
      </h2>
      <p className="text-text-2 line-clamp-3 max-w-xl text-base sm:text-lg">{item.synopsis}</p>
      <div className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {item.watchingNow ? (
          <span className="text-text inline-flex items-center gap-1.5 font-medium">
            <span aria-hidden="true" className="bg-live size-2 rounded-full" />
            {formatCount(item.watchingNow)} watching now
          </span>
        ) : null}
        {item.tags.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => onPlay(item.seed)}
          className="bg-accent hover:bg-accent-hover text-text inline-flex min-h-12 items-center gap-2 rounded-full px-7 text-base font-semibold shadow-(--shadow-card)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5 fill-current">
            <path d="M7 4.5v15l12.5-7.5z" />
          </svg>
          Play
        </button>
        <button
          type="button"
          onClick={() => onMoreInfo(item.seed)}
          className="glass text-text inline-flex min-h-12 items-center rounded-full border px-6 text-base font-semibold"
        >
          More info
        </button>
        <button
          type="button"
          onClick={() => onToggleList(item.seed)}
          aria-pressed={inList}
          className="glass text-text inline-flex min-h-12 items-center gap-1.5 rounded-full border px-5 text-sm font-semibold"
        >
          <span aria-hidden="true">{inList ? '✓' : '+'}</span> My list
        </button>
        <button
          type="button"
          onClick={() => onWatchTogether(item.seed)}
          className="text-text border-border-strong hover:border-text-2 inline-flex min-h-12 items-center rounded-full border px-5 text-sm font-semibold"
        >
          Watch together
        </button>
      </div>
    </>
  )
})

/**
 * Invisible, inert copies of every slide's copy, stacked in the copy cell: the cell is always as
 * tall as the tallest slide, so rotating to a longer title never shifts the layout (CLS).
 */
export function HeroSizers({
  featured,
  actions,
}: {
  featured: readonly HeroItem[]
  actions: HeroActions
}) {
  return featured.map((item) => (
    <div key={item.seed.slug} aria-hidden="true" inert className={`invisible ${HERO_COPY_CLASS}`}>
      <HeroCopy item={item} inList={false} {...actions} />
    </div>
  ))
}

/** Dark scrims over the scene so the copy always meets contrast. */
export function HeroScrims() {
  return (
    <>
      <div className="from-bg via-bg/70 absolute inset-0 bg-gradient-to-t to-transparent" />
      <div className="from-bg/90 absolute inset-0 bg-gradient-to-r via-transparent to-transparent" />
    </>
  )
}

/** Thumbnail picker and pause button (spec 5.2: a picker of three thumbnails). */
export function HeroPicker({
  featured,
  index,
  paused,
  userPaused,
  reduced,
  interval,
  onPick,
  onTogglePause,
}: {
  featured: readonly HeroItem[]
  index: number
  paused: boolean
  userPaused: boolean
  reduced: boolean
  interval: number
  onPick: (index: number) => void
  onTogglePause: () => void
}) {
  if (featured.length < 2) return null
  return (
    <div className="flex items-center gap-2">
      <div role="group" aria-label="Choose featured title" className="flex gap-2">
        {featured.map((item, i) => (
          <button
            key={item.seed.slug}
            type="button"
            aria-label={`Show ${item.seed.title}`}
            aria-pressed={i === index}
            onClick={() => onPick(i)}
            className={`relative h-11 w-16 overflow-hidden rounded-md border-2 transition-opacity sm:w-20 ${
              i === index
                ? 'border-text opacity-100'
                : 'border-transparent opacity-60 hover:opacity-90'
            }`}
          >
            <ArtImage
              seed={item.seed}
              aspect="backdrop"
              sizes="80px"
              saver
              decorative
              className="h-full w-full object-cover"
            />
            {i === index && !paused ? (
              <span
                key={`${index}-${String(paused)}`}
                aria-hidden="true"
                className="hero-timer bg-accent absolute bottom-0 left-0 h-0.5 w-full origin-left"
                style={{ animationDuration: `${interval}ms` }}
              />
            ) : null}
          </button>
        ))}
      </div>
      {!reduced ? (
        <button
          type="button"
          onClick={onTogglePause}
          aria-pressed={userPaused}
          className="text-text-2 hover:text-text inline-flex size-11 items-center justify-center rounded-full"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
            {userPaused ? (
              <path d="M7 4.5v15l12.5-7.5z" />
            ) : (
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            )}
          </svg>
          <span className="sr-only">{userPaused ? 'Resume rotation' : 'Pause rotation'}</span>
        </button>
      ) : null}
    </div>
  )
}
