import Link from 'next/link'
import { InlineScript } from '@/components/ui/InlineScript'

import { TitleRow } from '@/components/catalogue/TitleRow'
import { HomeHero } from '@/components/home/HomeHero'
import {
  LazyLiveNow,
  LazyMoments,
  LazyPartyInvite,
  LazyPersonal,
  LazyRow,
  LazyTop10,
} from '@/components/home/HomeLazy'
import { SectionErrorBoundary } from '@/components/ui/SectionErrorBoundary'
import { Skeleton } from '@/components/ui/Skeleton'
import type { HomeData } from '@/lib/home'
import { personalRowsScript } from '@/lib/home-personal'

function CoverflowPlaceholder({ title }: { title: string }) {
  // Same footprint as Top10Coverflow (header row + stage), so swapping it in shifts nothing.
  return (
    <div aria-busy="true">
      <div className="page-gutter flex h-11 items-center">
        <p className="text-xl font-bold sm:text-2xl">{title}</p>
      </div>
      <div className="page-gutter mt-4 h-[19rem] sm:h-[24rem]">
        <Skeleton className="mx-auto h-full w-48 sm:w-60" />
      </div>
    </div>
  )
}

/** A row of skeleton cards with the same structure, and so the same height, as the real row. */
function RowPlaceholder({
  id,
  title,
  aspect,
  itemClassName,
}: {
  id: string
  title: string
  aspect: string
  itemClassName?: string
}) {
  return (
    <TitleRow id={`${id}-placeholder`} title={title} itemClassName={itemClassName}>
      {/* Static blocks, not shimmering skeletons: these rows sit below the fold and the
          shimmer animates background-position, which repaints on the main thread. */}
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} aria-hidden="true" className={`bg-surface w-full rounded-md ${aspect}`} />
      ))}
    </TitleRow>
  )
}

const MOODS = [
  { slug: 'thrilled', label: 'Thrilled' },
  { slug: 'moved', label: 'Moved to tears' },
  { slug: 'laughing', label: 'Laughing' },
  { slug: 'scared', label: 'Scared' },
  { slug: 'mind-bent', label: 'Mind-bent' },
  { slug: 'cosy', label: 'Cosy' },
] as const

/**
 * Home, a server component: only the hero, the section boundaries and the lazy sections are
 * client code, so headings, the mood panel and placeholders cost no JavaScript (D-035). The
 * feed is server-rendered and regenerated every five minutes (ISR), so it arrives as a prop with
 * no client refetch; personal rows read device-local state on the client.
 */
export function HomeView({ data }: { data: HomeData }) {
  const top10Title = data.top10.title
  const momentsPlaceholder = (
    <RowPlaceholder
      id="moments"
      title="Moments happening now"
      aspect="aspect-video"
      itemClassName="w-64 sm:w-80"
    />
  )

  return (
    <div className="flex flex-col pb-8">
      {/* Chrome may paint a half-parsed page when the parser pauses (slow phones). Hold the first
          paint until the whole hero is parsed, so the header and hero never grow after it (D-050). */}
      <link rel="expect" href="#hero-end" {...{ blocking: 'render' }} />
      <SectionErrorBoundary name="Featured titles">
        <HomeHero hero={data.hero} />
      </SectionErrorBoundary>
      <span id="hero-end" hidden />

      <div className="relative z-10 flex flex-col gap-2">
        {/* Runs before the rows below are painted: reserves their space for returning viewers. */}
        <InlineScript code={personalRowsScript} />
        <SectionErrorBoundary name="Watch party invite">
          <LazyPartyInvite />
        </SectionErrorBoundary>
        <SectionErrorBoundary name="Your rows">
          <LazyPersonal
            continuePlaceholder={
              <RowPlaceholder
                id="continue-watching"
                title="Continue watching"
                aspect="aspect-video"
                itemClassName="w-64 sm:w-72"
              />
            }
            becausePlaceholder={
              <RowPlaceholder
                id="because-you-watched"
                title="Because you watched"
                aspect="aspect-[2/3]"
              />
            }
          />
        </SectionErrorBoundary>
        <SectionErrorBoundary name="Live now">
          <LazyLiveNow />
        </SectionErrorBoundary>
        <SectionErrorBoundary name={top10Title}>
          <LazyTop10 top10={data.top10} placeholder={<CoverflowPlaceholder title={top10Title} />} />
        </SectionErrorBoundary>
        {/* Shown only while something is happening (the real API has moments from Increment 9). */}
        {data.moments.length > 0 && (
          <SectionErrorBoundary name="Moments happening now">
            <LazyMoments moments={data.moments} placeholder={momentsPlaceholder} />
          </SectionErrorBoundary>
        )}
        <section
          aria-labelledby="mood-heading"
          className="page-gutter my-4 flex flex-col gap-3 py-2"
        >
          <h2
            id="mood-heading"
            className="font-display text-text text-xl font-semibold md:text-2xl"
          >
            How do you want to feel tonight?
          </h2>
          <ul className="flex flex-wrap gap-2">
            {MOODS.map((mood) => (
              <li key={mood.slug}>
                <Link
                  href={`/glow?mood=${mood.slug}`}
                  className="border-border text-text hover:border-gold hover:text-gold-text inline-flex min-h-11 items-center rounded-full border px-5"
                >
                  {mood.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>

        {data.rows.map((row) => (
          <SectionErrorBoundary key={row.slug} name={row.title}>
            {/* Below the fold: cards hydrate as the user scrolls near them (TBT, D-031). */}
            <LazyRow
              row={row}
              placeholder={<RowPlaceholder id={row.slug} title={row.title} aspect="aspect-[2/3]" />}
            />
          </SectionErrorBoundary>
        ))}
      </div>
    </div>
  )
}
