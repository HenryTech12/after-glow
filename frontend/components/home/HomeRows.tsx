'use client'

import { Top10Coverflow } from '@/components/3d/Top10Coverflow'
import { TitleCard } from '@/components/catalogue/TitleCard'
import { TitleRow } from '@/components/catalogue/TitleRow'
import { MotionRoot } from '@/components/motion/MotionRoot'
import { artSeed, titleHref } from '@/lib/catalogue'
import type { HomeData } from '@/lib/home'
import { useOpenTitle } from '@/lib/hooks/useOpenTitle'

// Home's below-the-fold sections. This module is loaded with React.lazy as each section nears
// the viewport, so its cards, the 3D kit and Framer Motion stay off Home's first paint (D-035).

export function HomeTop10({ top10 }: { top10: HomeData['top10'] }) {
  const openTitle = useOpenTitle()
  return (
    <MotionRoot>
      <Top10Coverflow
        title={top10.title}
        items={top10.items.map((i) => ({ seed: artSeed(i.card), rank: i.rank }))}
        href={(seed) => titleHref(seed)}
        onOpen={(seed) => openTitle(seed.slug, `top10-${seed.slug}`)}
      />
    </MotionRoot>
  )
}

export function HomeMoments({ moments }: { moments: HomeData['moments'] }) {
  return (
    <MotionRoot>
      <TitleRow id="moments" title="Moments happening now" itemClassName="w-64 sm:w-80">
        {moments.map((m) => (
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
    </MotionRoot>
  )
}

export function HomeRow({ row }: { row: HomeData['rows'][number] }) {
  return (
    <MotionRoot>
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
    </MotionRoot>
  )
}
