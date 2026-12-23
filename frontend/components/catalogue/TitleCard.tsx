'use client'

import { useRouter } from 'next/navigation'

import { Poster3D, type Poster3DVariant } from '@/components/3d/Poster3D'
import type { CardTitle } from '@/lib/api/types'
import { artSeed, titleHref, watchHref } from '@/lib/catalogue'
import { useOpenTitle } from '@/lib/hooks/useOpenTitle'
import { useWatchlist } from '@/lib/store/watchlist'

export interface TitleCardProps {
  title: CardTitle
  variant?: Poster3DVariant
  /** Distinguishes the same title in different rows, for the shared-element transition. */
  context: string
  rank?: number
  reason?: string
  progress?: number
  liveCount?: number
  momentAt?: string
  reactionLevel?: number
  priority?: boolean
  sizes?: string
  className?: string
  /** Where the card's Play goes; the title's start by default (e.g. a resume episode). */
  playHref?: string
}

/** A catalogue title as a Poster3D card wired to navigation and the device watchlist. */
export function TitleCard({
  title,
  variant = 'poster2x3',
  context,
  priority,
  playHref,
  ...rest
}: TitleCardProps) {
  const router = useRouter()
  const openTitle = useOpenTitle()
  const inList = useWatchlist((s) => s.items.some((e) => e.id === title.id))
  const toggle = useWatchlist((s) => s.toggle)
  const layoutId = `${context}-${title.slug}`
  const href = titleHref(title)

  return (
    <Poster3D
      seed={artSeed(title)}
      variant={variant}
      href={href}
      onOpen={() => openTitle(title.slug, layoutId)}
      layoutId={layoutId}
      isNew={title.is_new}
      rating={title.rating}
      onPlay={() => router.push(playHref ?? watchHref(title))}
      onToggleList={() => toggle(title.id)}
      inList={inList}
      priority={priority}
      {...rest}
    />
  )
}
