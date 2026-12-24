'use client'

import { type CSSProperties, useEffect, useId, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import {
  HERO_COPY_CLASS,
  HERO_SECTION_CLASS,
  type HeroActions,
  HeroCopy,
  type HeroItem,
  HeroPicker,
  HeroScrims,
  HeroSizers,
} from '@/components/3d/hero-parts'
import {
  POSTER_ROUNDED,
  POSTER_VARIANTS,
  PosterArt,
  PosterLink,
  PosterFloating,
  openInPlace,
  posterRootClass,
} from '@/components/3d/poster-parts'
import type { ArtSeed, TitleTreatment } from '@/lib/art'
import { svgUrl } from '@/lib/art/urls'
import { brokenImageRef } from '@/lib/hooks/useBrokenImage'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useActive } from '@/lib/hooks/useVisibility'

/**
 * The hero's first paint (D-035): the same markup HeroStage renders at rest, built from plain
 * elements, so Home can show the hero without Framer Motion or the 3D kit and swap in the
 * interactive HeroStage after `load`. Rest state means no tilt, no rotation, no particles: the
 * styles below are exactly what Framer Motion writes for its elements at rest. A unit test
 * compares the two heroes' server HTML byte for byte.
 *
 * It is not a dead picture while it waits: the buttons and poster work, a picked slide or pause
 * is handed to the interactive hero (onPick, onTogglePause), and scroll parallax runs, so the
 * swap never moves a layer.
 */
export interface HeroStaticProps extends HeroActions {
  items: readonly HeroItem[]
  href: (seed: ArtSeed) => string
  isInList?: (seed: ArtSeed) => boolean
  interval?: number
  /** Slide to show; the static hero never rotates by itself. */
  index?: number
  userPaused?: boolean
  onPick?: (index: number) => void
  onTogglePause?: () => void
}

const REST: CSSProperties = { transform: 'none' }

export function HeroStatic({
  items,
  href,
  onPlay,
  onMoreInfo,
  onToggleList,
  onWatchTogether,
  isInList = () => false,
  interval = 10_000,
  index = 0,
  userPaused = false,
  onPick = () => {},
  onTogglePause = () => {},
}: HeroStaticProps) {
  const featured = items.slice(0, 3)
  const policy = useMotionPolicy()
  const sectionRef = useRef<HTMLElement>(null)
  const farRef = useRef<HTMLImageElement>(null)
  const nearRef = useRef<HTMLImageElement>(null)
  const current = featured[index] ?? featured[0]
  const actions = { onPlay, onMoreInfo, onToggleList, onWatchTogether }
  const layered = !policy.saver

  // Scroll parallax, as HeroStage does it: far and near layers sink 50 px and 110 px as the hero
  // scrolls away, so a page scrolled before the swap shows the layers where HeroStage puts them.
  useEffect(() => {
    const section = sectionRef.current
    if (!section || policy.reduced || !layered) return
    let frame = 0
    const apply = () => {
      frame = 0
      const { top, height } = section.getBoundingClientRect()
      const progress = height > 0 ? Math.min(1, Math.max(0, -top / height)) : 0
      for (const [el, depth] of [
        [farRef.current, 50],
        [nearRef.current, 110],
      ] as const) {
        if (el) el.style.transform = progress > 0 ? `translateY(${progress * depth}px)` : 'none'
      }
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    apply()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
    }
  }, [policy.reduced, layered])

  if (!current) return null
  const { seed, treatment } = current
  const priority = index === 0

  return (
    <section
      ref={sectionRef}
      aria-roledescription="carousel"
      aria-label="Featured titles"
      className={HERO_SECTION_CLASS}
    >
      <div aria-hidden="true" className="absolute inset-0 -z-10" style={{ perspective: 1200 }}>
        <div className="absolute inset-[-6%]" style={REST}>
          <div
            className="absolute inset-0"
            data-testid="hero-scene"
            data-slug={seed.slug}
            style={{ opacity: 1 }}
          >
            {layered ? (
              <>
                <StaticSceneLayer src={svgUrl(seed.slug, 'backdrop', 'sky')} priority={priority} />
                <StaticSceneLayer
                  ref={farRef}
                  src={svgUrl(seed.slug, 'backdrop', 'far')}
                  priority={priority}
                />
                <StaticSceneLayer
                  ref={nearRef}
                  src={svgUrl(seed.slug, 'backdrop', 'near')}
                  priority={priority}
                />
              </>
            ) : (
              <ArtImage
                seed={seed}
                aspect="backdrop"
                sizes="100vw"
                saver
                priority={priority}
                decorative
                className="h-full w-full object-cover"
              />
            )}
          </div>
        </div>
        <HeroScrims />
      </div>

      <div className="page-gutter relative mx-auto grid w-full max-w-7xl grid-cols-1 items-end gap-8 pb-10 md:grid-cols-[1fr_auto] md:pb-16">
        <div className="grid items-end">
          <HeroSizers featured={featured} actions={actions} />
          <div className={HERO_COPY_CLASS} style={{ opacity: 1, transform: 'none' }}>
            <HeroCopy item={current} inList={isInList(seed)} {...actions} />
          </div>
        </div>

        <div className="flex items-end gap-6 md:flex-col md:items-end">
          <div className="w-32 sm:w-44 lg:w-64">
            <StaticHeroPoster
              key={seed.slug}
              seed={seed}
              treatment={treatment}
              layoutId={`hero-${seed.slug}`}
              href={href(seed)}
              onOpen={onMoreInfo}
              priority={priority}
            />
          </div>
          <HeroPicker
            featured={featured}
            index={index}
            paused
            userPaused={userPaused}
            reduced={policy.reduced}
            interval={interval}
            onPick={onPick}
            onTogglePause={onTogglePause}
          />
        </div>
      </div>
    </section>
  )
}

function StaticSceneLayer({
  src,
  priority,
  ref,
}: {
  src: string
  priority: boolean
  ref?: React.Ref<HTMLImageElement>
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    // Layered SVG art is resolution independent; next/image adds nothing here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={(img) => {
        brokenImageRef(() => setFailed(true))(img)
        if (typeof ref === 'function') ref(img)
        else if (ref) ref.current = img
      }}
      onError={() => setFailed(true)}
      src={src}
      alt=""
      draggable={false}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      className="absolute inset-0 h-full w-full object-cover"
      style={REST}
    />
  )
}

/** Poster3D's hero variant at rest: flat, unlit, no shadow drift. */
function StaticHeroPoster({
  seed,
  treatment,
  layoutId,
  href,
  onOpen,
  priority,
}: {
  seed: ArtSeed
  treatment: TitleTreatment
  layoutId: string
  href: string
  onOpen: (seed: ArtSeed) => void
  priority: boolean
}) {
  const spec = POSTER_VARIANTS.hero
  const policy = useMotionPolicy()
  const rootRef = useRef<HTMLDivElement>(null)
  const active = useActive(rootRef)
  const [layerFailed, setLayerFailed] = useState(false)
  const reasonId = useId()
  const layered = !policy.saver && !layerFailed
  const sway = policy.touch && !policy.reduced && layered && active

  return (
    <div
      ref={rootRef}
      data-morph-id={layoutId}
      data-variant="hero"
      data-layered={layered ? 'true' : 'false'}
      className={posterRootClass(spec, 'hero', '')}
      style={{ perspective: 900 }}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-[10%] -bottom-3 h-6 rounded-full bg-black/80 blur-xl"
        style={REST}
      />
      <div
        className={`absolute inset-0 ${sway ? 'poster-sway' : ''}`}
        data-sway={sway ? 'true' : 'false'}
        style={{ transformStyle: 'preserve-3d' }}
      >
        <div
          data-testid="poster-plane"
          className="absolute inset-0"
          style={{ transform: 'none', transformStyle: 'preserve-3d' }}
        >
          <PosterArt
            seed={seed}
            spec={spec}
            layered={layered}
            saver={policy.saver}
            priority={priority}
            onLayerFail={() => setLayerFailed(true)}
            glare={
              <div
                aria-hidden="true"
                className="poster-glare absolute inset-0"
                style={{ opacity: 0 }}
              />
            }
            rim={
              <div
                aria-hidden="true"
                className={`poster-rim pointer-events-none absolute inset-0 ${POSTER_ROUNDED}`}
                style={{ opacity: 0 }}
              />
            }
          />
          <PosterFloating
            seed={seed}
            variant="hero"
            spec={spec}
            treatment={treatment}
            layered={layered}
            badges={[]}
            showActions={false}
          />
        </div>
      </div>
      <PosterLink
        seed={seed}
        href={href}
        onClick={(e) => openInPlace(e, seed, onOpen)}
        reasonId={reasonId}
      />
    </div>
  )
}
