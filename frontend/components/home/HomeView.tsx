'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Suspense, lazy, useMemo } from 'react'

import { HeroStage } from '@/components/3d/HeroStage'
import { TitleCard } from '@/components/catalogue/TitleCard'
import { TitleRow } from '@/components/catalogue/TitleRow'
import { DeferredSection } from '@/components/ui/DeferredSection'
import { SectionErrorBoundary } from '@/components/ui/SectionErrorBoundary'
import { Skeleton } from '@/components/ui/Skeleton'
import { artSeed, titleHref, watchHref } from '@/lib/catalogue'
import type { HomeData } from '@/lib/home'
import { useOpenTitle } from '@/lib/hooks/useOpenTitle'
import { useWatchlist } from '@/lib/store/watchlist'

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

// Below the fold and not an LCP candidate: React.lazy starts the download only when the
// DeferredSection first renders it, i.e. as the user nears the row (next/dynamic would preload).
const Top10Coverflow = lazy(() =>
  import('@/components/3d/Top10Coverflow').then((mod) => ({ default: mod.Top10Coverflow })),
)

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

const HERO_REACTIONS = ['😮', '😂', '🔥', '😭', '👏'] as const

/**
 * The hero, with its own watchlist subscription: when the device watchlist loads after
 * hydration, only the hero re-renders, not every row on Home (TBT, D-031).
 */
function HomeHero({ hero }: { hero: HomeData['hero'] }) {
  const router = useRouter()
  const openTitle = useOpenTitle()
  const watchlist = useWatchlist((s) => s.items)
  const toggle = useWatchlist((s) => s.toggle)
  const idBySlug = useMemo(() => new Map(hero.map((h) => [h.item.seed.slug, h.id])), [hero])
  const items = useMemo(() => hero.map((h) => h.item), [hero])
  const idOf = (slug: string) => idBySlug.get(slug) ?? slug
  return (
    <HeroStage
      items={items}
      href={(seed) => titleHref(seed)}
      onPlay={(seed) => router.push(watchHref(seed))}
      onMoreInfo={(seed) => openTitle(seed.slug, `hero-${seed.slug}`)}
      onToggleList={(seed) => toggle(idOf(seed.slug))}
      onWatchTogether={(seed) => router.push(`/parties?start=${seed.slug}`)}
      isInList={(seed) => watchlist.some((e) => e.id === idOf(seed.slug))}
      reactions={HERO_REACTIONS}
    />
  )
}

/**
 * Home. The feed is server-rendered and regenerated every five minutes (ISR), so it arrives as
 * a prop with no client refetch; personal rows read device-local state on the client.
 */
export function HomeView({ data }: { data: HomeData }) {
  const openTitle = useOpenTitle()
  const top10Title = data.top10.title

  return (
    <div className="flex flex-col pb-8">
      <SectionErrorBoundary name="Featured titles">
        <HomeHero hero={data.hero} />
      </SectionErrorBoundary>

      <div className="relative z-10 flex flex-col gap-2">
        <SectionErrorBoundary name={top10Title}>
          <DeferredSection placeholder={<CoverflowPlaceholder title={top10Title} />}>
            <Suspense fallback={<CoverflowPlaceholder title={top10Title} />}>
              <Top10Coverflow
                title={top10Title}
                items={data.top10.items.map((i) => ({ seed: artSeed(i.card), rank: i.rank }))}
                href={(seed) => titleHref(seed)}
                onOpen={(seed) => openTitle(seed.slug, `top10-${seed.slug}`)}
              />
            </Suspense>
          </DeferredSection>
        </SectionErrorBoundary>
        <SectionErrorBoundary name="Moments happening now">
          <DeferredSection
            placeholder={
              <RowPlaceholder
                id="moments"
                title="Moments happening now"
                aspect="aspect-video"
                itemClassName="w-64 sm:w-80"
              />
            }
          >
            <TitleRow id="moments" title="Moments happening now" itemClassName="w-64 sm:w-80">
              {data.moments.map((m) => (
                <TitleCard
                  key={m.id}
                  title={m.card}
                  variant="moment"
                  context="moments"
                  liveCount={m.live}
                  momentAt={m.at}
                  reactionLevel={m.level}
                  sizes="(min-width: 640px) 320px, 256px"
                />
              ))}
            </TitleRow>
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
              <TitleRow id={row.slug} title={row.title}>
                {row.items.map((t) => (
                  <TitleCard
                    key={t.id}
                    title={t}
                    context={row.slug}
                    sizes="(min-width: 640px) 176px, 144px"
                  />
                ))}
              </TitleRow>
            </DeferredSection>
          </SectionErrorBoundary>
        ))}
      </div>
    </div>
  )
}
