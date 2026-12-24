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
import { type PointerEvent, useEffect, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { Poster3D } from '@/components/3d/Poster3D'
import {
  HERO_COPY_CLASS,
  HERO_SECTION_CLASS,
  HeroCopy,
  type HeroItem,
  HeroPicker,
  HeroScrims,
  HeroSizers,
} from '@/components/3d/hero-parts'
import { type ArtSeed, rngFor, svgUrl } from '@/lib/art/meta'
import { brokenImageRef } from '@/lib/hooks/useBrokenImage'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useAfterIdle } from '@/lib/hooks/useAfterIdle'
import { useInView, usePageVisible } from '@/lib/hooks/useVisibility'

export type { HeroItem } from '@/components/3d/hero-parts'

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
  /** Slide and pause state to start from, e.g. picked on the static first-paint hero. */
  initialIndex?: number
  initialPaused?: boolean
}

const DEPTH = { sky: 6, far: 14, near: 26 } as const

/**
 * Full-bleed hero (spec 5.2): a layered scene with pointer and scroll parallax, a tilting
 * featured poster and flat, crisp copy beside it. Rotates between up to three titles; pauses on
 * hover, focus, scroll-away, hidden tab, reduced motion and Data Saver, or with the pause button.
 */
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
  initialIndex = 0,
  initialPaused = false,
}: HeroStageProps) {
  const featured = items.slice(0, 3)
  const policy = useMotionPolicy()
  const sectionRef = useRef<HTMLElement>(null)
  const inView = useInView(sectionRef)
  const pageVisible = usePageVisible()
  const settled = useAfterIdle()
  const [index, setIndex] = useState(initialIndex)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [userPaused, setUserPaused] = useState(initialPaused)
  const current = featured[index] ?? featured[0]
  const actions = { onPlay, onMoreInfo, onToggleList, onWatchTogether }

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
      className={HERO_SECTION_CLASS}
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
        <HeroScrims />
      </div>

      {showExtras && reactions.length > 0 ? <RisingReactions reactions={reactions} /> : null}

      <div className="page-gutter relative mx-auto grid w-full max-w-7xl grid-cols-1 items-end gap-8 pb-10 md:grid-cols-[1fr_auto] md:pb-16">
        <div className="grid items-end">
          <HeroSizers featured={featured} actions={actions} />
          <AnimatePresence mode="wait" initial={false}>
            <m.div
              key={seed.slug}
              className={HERO_COPY_CLASS}
              initial={{ opacity: 0, y: policy.reduced ? 0 : 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: policy.reduced ? 0 : -8 }}
              transition={{ duration: policy.reduced ? 0.15 : 0.35 }}
            >
              <HeroCopy item={current} inList={isInList(seed)} {...actions} />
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
          <HeroPicker
            featured={featured}
            index={index}
            paused={paused}
            userPaused={userPaused}
            reduced={policy.reduced}
            interval={interval}
            onPick={setIndex}
            onTogglePause={() => setUserPaused((p) => !p)}
          />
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
