'use client'

import { m } from 'framer-motion'
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from 'react'

import { Poster3D } from '@/components/3d/Poster3D'
import type { ArtSeed } from '@/lib/art'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

export interface CoverflowItem {
  seed: ArtSeed
  rank: number
}

export interface Top10CoverflowProps {
  /** Row heading, e.g. "Top 10 in Nigeria today". */
  title: string
  items: readonly CoverflowItem[]
  href: (seed: ArtSeed) => string
  onOpen?: (seed: ArtSeed) => void
  layoutIdPrefix?: string
  initialIndex?: number
}

const SWIPE_PX = 40

/** Placement of an item `offset` steps from the centre. Pure, so it is unit tested. */
export function coverflowPose(offset: number, reduced: boolean) {
  const side = Math.sign(offset)
  const distance = Math.abs(offset)
  return {
    x: `${reduced ? offset * 70 : side * (distance === 0 ? 0 : 64 + (distance - 1) * 34)}%`,
    rotateY: reduced || distance === 0 ? 0 : -side * Math.min(distance, 1) * 42,
    z: reduced || distance === 0 ? 0 : -Math.min(distance, 4) * 120,
    opacity: distance > 3 ? 0 : 1,
    dim: Math.min(distance * 0.28, 0.75),
    zIndex: 100 - distance,
  }
}

/** Next index for a key press, or null when the key is not a carousel key. */
export function coverflowKey(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight':
      return Math.min(count - 1, index + 1)
    case 'ArrowLeft':
      return Math.max(0, index - 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

/**
 * 3D Top 10 carousel (spec 5.4): rotateY / translateZ with depth dimming, outlined rank
 * numerals, drag or swipe, arrow keys and buttons. The centred poster opens the detail view.
 */
export function Top10Coverflow({
  title,
  items,
  href,
  onOpen,
  layoutIdPrefix = 'top10',
  initialIndex = 0,
}: Top10CoverflowProps) {
  const policy = useMotionPolicy()
  const [index, setIndex] = useState(Math.min(initialIndex, Math.max(0, items.length - 1)))
  const headingId = useId()
  const stageId = useId()
  const drag = useRef<{ x: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  // Side posters mount one task after the centred one, so the first commit stays short (TBT).
  const [warm, setWarm] = useState(false)
  useEffect(() => {
    const t = window.setTimeout(() => setWarm(true), 0)
    return () => window.clearTimeout(t)
  }, [])

  const go = (next: number) => setIndex(Math.max(0, Math.min(items.length - 1, next)))
  const current = items[index]

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = coverflowKey(e.key, index, items.length)
    if (next === null) return
    e.preventDefault()
    go(next)
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, moved: false }
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current && Math.abs(e.clientX - drag.current.x) > 8) drag.current.moved = true
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    drag.current = null
    if (!start) return
    const dx = e.clientX - start.x
    if (Math.abs(dx) >= SWIPE_PX) {
      suppressClick.current = true
      go(index + (dx < 0 ? 1 : -1))
    }
  }

  if (!current) return null

  return (
    <section aria-labelledby={headingId} className="relative">
      <div className="page-gutter flex items-center justify-between gap-4">
        <h2 id={headingId} className="text-xl font-bold sm:text-2xl">
          {title}
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => go(index - 1)}
            disabled={index === 0}
            aria-controls={stageId}
            className="border-border-strong text-text inline-flex size-11 items-center justify-center rounded-full border disabled:opacity-40"
          >
            <span aria-hidden="true">‹</span>
            <span className="sr-only">Previous title</span>
          </button>
          <button
            type="button"
            onClick={() => go(index + 1)}
            disabled={index === items.length - 1}
            aria-controls={stageId}
            className="border-border-strong text-text inline-flex size-11 items-center justify-center rounded-full border disabled:opacity-40"
          >
            <span aria-hidden="true">›</span>
            <span className="sr-only">Next title</span>
          </button>
        </div>
      </div>

      <div
        id={stageId}
        role="group"
        aria-roledescription="carousel"
        aria-label={`${title}. Use the arrow keys to browse.`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            suppressClick.current = false
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        className="relative mt-4 h-[19rem] touch-pan-y overflow-hidden select-none focus-visible:outline-offset-[-4px] sm:h-[24rem]"
        style={{ perspective: 1200 }}
      >
        {items.map((item, i) => {
          const offset = i - index
          // Items more than four places out are fully transparent (pose.opacity 0) and are not
          // mounted at all; the one four places out mounts, still transparent, so it is in
          // place before it fades in (D-031).
          if (Math.abs(offset) > 4) return null
          const pose = coverflowPose(offset, policy.reduced)
          const centred = offset === 0
          return (
            <m.div
              key={item.seed.slug}
              data-testid="coverflow-item"
              data-centred={centred ? 'true' : 'false'}
              className="absolute top-4 left-1/2 w-[10.5rem] -translate-x-[60%] sm:w-[13.5rem]"
              style={{ zIndex: pose.zIndex, transformStyle: 'preserve-3d' }}
              initial={false}
              animate={{ x: pose.x, rotateY: pose.rotateY, z: pose.z, opacity: pose.opacity }}
              transition={{ type: 'spring', stiffness: 220, damping: 28 }}
              onClick={centred ? undefined : () => go(i)}
              aria-hidden={centred ? undefined : true}
            >
              <div inert={!centred}>
                {/* A poster mounts once the item is close enough to be seen; until then an
                    empty box with the poster's ratio keeps the item's size. */}
                {!centred && (!warm || Math.abs(offset) > 3) ? (
                  <div className="aspect-[2/3] w-full" />
                ) : (
                  <Poster3D
                    seed={item.seed}
                    variant="top10"
                    rank={centred ? item.rank : undefined}
                    href={href(item.seed)}
                    onOpen={onOpen}
                    layoutId={centred ? `${layoutIdPrefix}-${item.seed.slug}` : undefined}
                    tilt={centred}
                    sizes="(min-width: 640px) 170px, 130px"
                  />
                )}
              </div>
              <m.div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[var(--radius-md)] bg-black"
                initial={false}
                animate={{ opacity: pose.dim }}
              />
            </m.div>
          )
        })}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {`${index + 1} of ${items.length}: number ${current.rank}, ${current.seed.title}`}
      </p>
    </section>
  )
}
