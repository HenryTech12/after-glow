'use client'

import Link from 'next/link'
import { Suspense, lazy } from 'react'

import { TitleRow } from '@/components/catalogue/TitleRow'
import { HomeHero } from '@/components/home/HomeHero'
import { DeferredSection } from '@/components/ui/DeferredSection'
import { SectionErrorBoundary } from '@/components/ui/SectionErrorBoundary'
import { Skeleton } from '@/components/ui/Skeleton'
import type { HomeData } from '@/lib/home'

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

// Below the fold and not LCP candidates: React.lazy starts the download only when a
// DeferredSection first renders a section, i.e. as the user nears it (next/dynamic would
// preload). One module holds all three, so it downloads once (D-035).
const HomeTop10 = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeTop10 })))
const HomeMoments = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeMoments })))
const HomeRow = lazy(() => import('./HomeRows').then((mod) => ({ default: mod.HomeRow })))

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
 * Home. The feed is server-rendered and regenerated every five minutes (ISR), so it arrives as
 * a prop with no client refetch; personal rows read device-local state on the client.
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
      <SectionErrorBoundary name="Featured titles">
        <HomeHero hero={data.hero} />
      </SectionErrorBoundary>

      <div className="relative z-10 flex flex-col gap-2">
        <SectionErrorBoundary name={top10Title}>
          <DeferredSection placeholder={<CoverflowPlaceholder title={top10Title} />}>
            <Suspense fallback={<CoverflowPlaceholder title={top10Title} />}>
              <HomeTop10 top10={data.top10} />
            </Suspense>
          </DeferredSection>
        </SectionErrorBoundary>
        <SectionErrorBoundary name="Moments happening now">
          <DeferredSection placeholder={momentsPlaceholder}>
            <Suspense fallback={momentsPlaceholder}>
              <HomeMoments moments={data.moments} />
            </Suspense>
          </DeferredSection>
        </SectionErrorBoundary>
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
                  href={`/discover?mood=${mood.slug}`}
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
            <DeferredSection
              placeholder={<RowPlaceholder id={row.slug} title={row.title} aspect="aspect-[2/3]" />}
            >
              <Suspense
                fallback={<RowPlaceholder id={row.slug} title={row.title} aspect="aspect-[2/3]" />}
              >
                <HomeRow row={row} />
              </Suspense>
            </DeferredSection>
          </SectionErrorBoundary>
        ))}
      </div>
    </div>
  )
}
