'use client'

import {
  AnimatePresence,
  type MotionValue,
  m,
  useMotionValue,
  useScroll,
  useSpring,
  useTransform,
} from 'framer-motion'
import { type PointerEvent, memo, useEffect, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { Poster3D, formatCount } from '@/components/3d/Poster3D'
import { type ArtSeed, rngFor, svgUrl } from '@/lib/art'
import { brokenImageRef } from '@/lib/hooks/useBrokenImage'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useAfterIdle } from '@/lib/hooks/useAfterIdle'
import { useInView, usePageVisible } from '@/lib/hooks/useVisibility'

export interface HeroItem {
  seed: ArtSeed
  synopsis: string
  tags: readonly string[]
  /** Short badge above the title, e.g. "#1 in Nigeria today". */
  badge?: string
  watchingNow?: number
}

export interface HeroStageProps {
  items: readonly HeroItem[]
  href: (seed: ArtSeed) => string
  onPlay: (seed: ArtSeed) => void
  onMoreInfo: (seed: ArtSeed) => void
  onToggleList: (seed: ArtSeed) => void
  onWatchTogether: (seed: ArtSeed) => void
  isInList?: (seed: ArtSeed) => boolean
  /** Floating decorative reactions from live circle activity. */
  reactions?: readonly string[]
  /** Auto-rotate interval in ms (spec: about 10 s). */
  interval?: number
  layoutIdPrefix?: string
}

const DEPTH = { sky: 6, far: 14, near: 26 } as const

/**
 * Full-bleed hero (spec 5.2): a layered scene with pointer and scroll parallax, a tilting
 * featured poster and flat, crisp copy beside it. Rotates between up to three titles; pauses on
 * hover, focus, scroll-away, hidden tab, reduced motion and Data Saver, or with the pause button.
 */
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
const HeroCopy = memo(function HeroCopy({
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

export function HeroStage({
  items,
  href,
  onPlay,
  onMoreInfo,
  onToggleList,
  onWatchTogether,
  isInList = () => false,
  reactions = [],
  interval = 10_000,
  layoutIdPrefix = 'hero',
}: HeroStageProps) {
  const featured = items.slice(0, 3)
  const policy = useMotionPolicy()
  const sectionRef = useRef<HTMLElement>(null)
  const inView = useInView(sectionRef)
  const pageVisible = usePageVisible()
  const settled = useAfterIdle()
  const [index, setIndex] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [userPaused, setUserPaused] = useState(false)
  const current = featured[index] ?? featured[0]

  const paused = hovered || focused || userPaused || !inView || !pageVisible || policy.reduced
  useEffect(() => {
    if (paused || featured.length < 2) return
    const t = window.setTimeout(() => setIndex((i) => (i + 1) % featured.length), interval)
    return () => window.clearTimeout(t)
  }, [paused, index, featured.length, interval])

  // Pointer parallax for the scene, sampled per frame by framer's motion values.
  const px = useMotionValue(0)
  const py = useMotionValue(0)
  const sx = useSpring(px, { stiffness: 90, damping: 20 })
  const sy = useSpring(py, { stiffness: 90, damping: 20 })
  const sceneRotateY = useTransform(sx, (v) => v * 10)
  const sceneRotateX = useTransform(sy, (v) => -v * 8)
  const layerX = (depth: number) => (v: number) => -v * depth
  const skyX = useTransform(sx, layerX(DEPTH.sky))
  const farX = useTransform(sx, layerX(DEPTH.far))
  const nearX = useTransform(sx, layerX(DEPTH.near))

  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ['start start', 'end start'],
  })
  const farY = useTransform(scrollYProgress, [0, 1], [0, policy.reduced ? 0 : 50])
  const nearY = useTransform(scrollYProgress, [0, 1], [0, policy.reduced ? 0 : 110])

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (!policy.pointerTilt || e.pointerType === 'touch') return
    const r = e.currentTarget.getBoundingClientRect()
    px.set((e.clientX - r.left) / r.width - 0.5)
    py.set((e.clientY - r.top) / r.height - 0.5)
  }

  if (!current) return null
  const { seed } = current
  const layered = !policy.saver
  const fade = { duration: policy.reduced ? 0.2 : 0.8, ease: [0.22, 1, 0.36, 1] as const }
  // Decorative extras start once the page has settled, never during hydration (D-031).
  const showExtras = settled && !policy.reduced && inView && pageVisible

  return (
    <section
      ref={sectionRef}
      aria-roledescription="carousel"
      aria-label="Featured titles"
      className="relative isolate flex min-h-[86svh] items-end overflow-hidden pt-(--nav-height)"
      onPointerEnter={(e) => e.pointerType !== 'touch' && setHovered(true)}
      onPointerLeave={() => {
        setHovered(false)
        px.set(0)
        py.set(0)
      }}
      onPointerMove={onPointerMove}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      {/* Scene: decorative, behind everything. */}
      <div aria-hidden="true" className="absolute inset-0 -z-10" style={{ perspective: 1200 }}>
        <m.div
          className="absolute inset-[-6%]"
          style={{ rotateX: sceneRotateX, rotateY: sceneRotateY }}
        >
          <AnimatePresence initial={false}>
            <m.div
              key={seed.slug}
              className="absolute inset-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
              data-testid="hero-scene"
              data-slug={seed.slug}
            >
              {layered ? (
                <>
                  <SceneLayer
                    src={svgUrl(seed.slug, 'backdrop', 'sky')}
                    x={skyX}
                    priority={index === 0}
                  />
                  <SceneLayer
                    src={svgUrl(seed.slug, 'backdrop', 'far')}
                    x={farX}
                    y={farY}
                    priority={index === 0}
                  />
                  <SceneLayer
                    src={svgUrl(seed.slug, 'backdrop', 'near')}
                    x={nearX}
                    y={nearY}
                    priority={index === 0}
                  />
                </>
              ) : (
                <ArtImage
                  seed={seed}
                  aspect="backdrop"
                  sizes="100vw"
                  saver
                  priority={index === 0}
                  decorative
                  className="h-full w-full object-cover"
                />
              )}
            </m.div>
          </AnimatePresence>
        </m.div>
        {showExtras && layered ? <Particles seedKey={seed.slug} /> : null}
        <div className="from-bg via-bg/70 absolute inset-0 bg-gradient-to-t to-transparent" />
        <div className="from-bg/90 absolute inset-0 bg-gradient-to-r via-transparent to-transparent" />
      </div>

      {showExtras && reactions.length > 0 ? <RisingReactions reactions={reactions} /> : null}

      <div className="page-gutter relative mx-auto grid w-full max-w-7xl grid-cols-1 items-end gap-8 pb-10 md:grid-cols-[1fr_auto] md:pb-16">
        <div className="grid items-end">
          {featured.map((item) => (
            <div
              key={item.seed.slug}
              aria-hidden="true"
              inert
              className="invisible col-start-1 row-start-1 flex max-w-2xl flex-col gap-4"
            >
              <HeroCopy
                item={item}
                inList={false}
                onPlay={onPlay}
                onMoreInfo={onMoreInfo}
                onToggleList={onToggleList}
                onWatchTogether={onWatchTogether}
              />
            </div>
          ))}
          <AnimatePresence mode="wait" initial={false}>
            <m.div
              key={seed.slug}
              className="col-start-1 row-start-1 flex max-w-2xl flex-col gap-4"
              initial={{ opacity: 0, y: policy.reduced ? 0 : 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: policy.reduced ? 0 : -8 }}
              transition={{ duration: policy.reduced ? 0.15 : 0.35 }}
            >
              <HeroCopy
                item={current}
                inList={isInList(seed)}
                onPlay={onPlay}
                onMoreInfo={onMoreInfo}
                onToggleList={onToggleList}
                onWatchTogether={onWatchTogether}
              />
            </m.div>
          </AnimatePresence>
        </div>

        <div className="flex items-end gap-6 md:flex-col md:items-end">
          <div className="w-32 sm:w-44 lg:w-64">
            <Poster3D
              key={seed.slug}
              seed={seed}
              variant="hero"
              href={href(seed)}
              onOpen={onMoreInfo}
              layoutId={`${layoutIdPrefix}-${seed.slug}`}
              priority={index === 0}
            />
          </div>
          {featured.length > 1 ? (
            <div className="flex items-center gap-2">
              <div role="group" aria-label="Choose featured title" className="flex gap-2">
                {featured.map((item, i) => (
                  <button
                    key={item.seed.slug}
                    type="button"
                    aria-label={`Show ${item.seed.title}`}
                    aria-pressed={i === index}
                    onClick={() => setIndex(i)}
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
              {!policy.reduced ? (
                <button
                  type="button"
                  onClick={() => setUserPaused((p) => !p)}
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
                  <span className="sr-only">
                    {userPaused ? 'Resume rotation' : 'Pause rotation'}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}

function SceneLayer({
  src,
  x,
  y,
  priority,
}: {
  src: string
  x: MotionValue<number>
  y?: MotionValue<number>
  priority: boolean
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    <m.img
      ref={brokenImageRef(() => setFailed(true))}
      onError={() => setFailed(true)}
      src={src}
      alt=""
      draggable={false}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      className="absolute inset-0 h-full w-full object-cover"
      style={{ x, y }}
    />
  )
}

/** Drifting light motes over the scene. Positions are seeded so server and client agree. */
function Particles({ seedKey }: { seedKey: string }) {
  const rng = rngFor(seedKey, 'particles')
  const motes = Array.from({ length: 18 }, (_, i) => ({
    id: i,
    left: `${(rng() * 100).toFixed(2)}%`,
    top: `${(30 + rng() * 60).toFixed(2)}%`,
    size: 1.5 + rng() * 2.5,
    delay: `${(-rng() * 12).toFixed(2)}s`,
    duration: `${(9 + rng() * 8).toFixed(2)}s`,
  }))
  return (
    <div className="pointer-events-none absolute inset-0" data-testid="hero-particles">
      {motes.map((p) => (
        <span
          key={p.id}
          className="hero-mote bg-gold-text absolute rounded-full"
          style={{
            left: p.left,
            top: p.top,
            width: p.size,
            height: p.size,
            animationDelay: p.delay,
            animationDuration: p.duration,
          }}
        />
      ))}
    </div>
  )
}

function RisingReactions({ reactions }: { reactions: readonly string[] }) {
  const rng = rngFor('reactions', reactions.join(''))
  const items = Array.from({ length: 8 }, (_, i) => ({
    id: i,
    emoji: reactions[i % reactions.length],
    left: `${(55 + rng() * 40).toFixed(1)}%`,
    delay: `${(i * 1.4 + rng()).toFixed(2)}s`,
  }))
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-[5] overflow-hidden">
      {items.map((r) => (
        <span
          key={r.id}
          className="rising-reaction absolute bottom-0 text-2xl"
          style={{ left: r.left, animationDelay: r.delay }}
        >
          {r.emoji}
        </span>
      ))}
    </div>
  )
}
