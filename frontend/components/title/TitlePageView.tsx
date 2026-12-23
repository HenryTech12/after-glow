'use client'

import type { ComponentProps } from 'react'

import { MotionRoot } from '@/components/motion/MotionRoot'
import { ArtImage } from '@/components/art/ArtImage'
import type { TitleDetail } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

import { TitleDetailBody } from './TitleDetailBody'

/** Full-page title detail, for direct loads and shared links. */
function TitlePageViewInner({ title }: { title: TitleDetail }) {
  const policy = useMotionPolicy()
  const seed = artSeed(title)
  return (
    <article aria-labelledby="title-heading">
      <div className="relative -mt-(--nav-height) aspect-[4/3] max-h-[78dvh] w-full overflow-hidden sm:aspect-[21/9]">
        <ArtImage
          seed={seed}
          aspect="backdrop"
          sizes="100vw"
          saver={policy.saver}
          priority
          decorative
          className="h-full w-full object-cover"
        />
        <div
          aria-hidden="true"
          className="from-bg via-bg/50 absolute inset-0 bg-gradient-to-t to-transparent"
        />
      </div>
      <div className="page-gutter relative mx-auto -mt-28 flex max-w-5xl flex-col gap-4 pb-16 sm:-mt-40">
        {title.artwork.kicker ? (
          <p className="text-gold-text text-xs font-semibold tracking-[0.14em] uppercase">
            {title.artwork.kicker}
          </p>
        ) : null}
        <h1 id="title-heading" className="font-display text-4xl font-extrabold sm:text-6xl">
          {title.title}
        </h1>
        <TitleDetailBody title={title} />
      </div>
    </article>
  )
}

/** TitlePageView inside its motion island (D-035): its posters and transitions animate. */
export function TitlePageView(props: ComponentProps<typeof TitlePageViewInner>) {
  return (
    <MotionRoot>
      <TitlePageViewInner {...props} />
    </MotionRoot>
  )
}
