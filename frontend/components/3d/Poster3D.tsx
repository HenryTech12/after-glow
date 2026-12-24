'use client'

import { type MouseEvent, type PointerEvent, useEffect, useId, useRef, useState } from 'react'

import {
  POSTER_ROUNDED,
  POSTER_VARIANTS,
  PosterArt,
  PosterLink,
  PosterFloating,
  type Poster3DVariant,
  openInPlace,
  posterBadges,
  posterRootClass,
} from '@/components/3d/poster-parts'
import { PosterExtras } from '@/components/3d/poster-extras'
import type { PosterTilt } from '@/components/3d/poster-tilt'
import { afterLoad } from '@/lib/afterLoad'
import { type ArtSeed, describeArt } from '@/lib/art/meta'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useActive } from '@/lib/hooks/useVisibility'

export { POSTER_VARIANTS, formatCount, type Poster3DVariant } from '@/components/3d/poster-parts'

let tiltModule: Promise<typeof import('@/components/3d/poster-tilt')> | null = null

/** The tilt driver, fetched once per page; a failed fetch is retried on the next need. */
function loadPosterTilt() {
  tiltModule ??= import('@/components/3d/poster-tilt').catch((error: unknown) => {
    tiltModule = null
    throw error
  })
  return tiltModule
}

// Fine pointers (mouse, trackpad, pen) hover cards, so the driver is fetched as soon as the
// page has loaded and the first hover tilts at once. Touch devices do not fetch it up front.
if (
  typeof window !== 'undefined' &&
  window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
) {
  void afterLoad()
    .then(loadPosterTilt)
    .catch(() => {})
}

export interface Poster3DProps {
  seed: ArtSeed
  variant: Poster3DVariant
  /** Destination when opened (detail page). */
  href: string
  /** Called instead of navigating on a plain click, e.g. to open the detail modal in place. */
  onOpen?: (seed: ArtSeed) => void
  /** Shared-element id: the detail view's artwork flies from the card with this id (D-054). */
  layoutId?: string
  rank?: number
  badges?: readonly string[]
  isNew?: boolean
  rating?: number
  /** People watching right now (live parties and circles). */
  liveCount?: number
  /** Resume progress, 0 to 1. */
  progress?: number
  /** "Because you watched …" line shown on hover and focus. */
  reason?: string
  /** Moment variant: scene time label and reaction intensity 0 to 1. */
  momentAt?: string
  reactionLevel?: number
  onPlay?: (seed: ArtSeed) => void
  onToggleList?: (seed: ArtSeed) => void
  inList?: boolean
  /** Turn pointer tilt off (e.g. for items that are not centred in a coverflow). */
  tilt?: boolean
  priority?: boolean
  sizes?: string
  className?: string
}

/**
 * Layered, pointer-reactive artwork card (spec 5.1). Artwork and title treatment live on the
 * 3D plane; controls, reason and progress stay flat 2D so they never blur.
 *
 * The card renders without Framer Motion (D-054). Its tilt and lift come from `poster-tilt`,
 * fetched after `load` on fine-pointer devices, and attached on hover, focus, or when the user
 * has turned on phone tilt. Touch devices that never focus a card never download it.
 */
export function Poster3D({
  seed,
  variant,
  href,
  onOpen,
  layoutId,
  rank,
  badges = [],
  isNew = false,
  rating,
  liveCount,
  progress,
  reason,
  momentAt,
  reactionLevel,
  onPlay,
  onToggleList,
  inList = false,
  tilt: tiltAllowed = true,
  priority = false,
  sizes,
  className = '',
}: Poster3DProps) {
  const spec = POSTER_VARIANTS[variant]
  const art = describeArt(seed)
  const policy = useMotionPolicy()
  const rootRef = useRef<HTMLDivElement>(null)
  const planeRef = useRef<HTMLDivElement>(null)
  const shadowRef = useRef<HTMLDivElement>(null)
  const glareRef = useRef<HTMLDivElement>(null)
  const rimRef = useRef<HTMLDivElement>(null)
  const active = useActive(rootRef)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [layerFailed, setLayerFailed] = useState(false)
  const [driver, setDriver] = useState<PosterTilt | null>(null)
  // The pointer's last position over the card, applied when the driver arrives.
  const lastPoint = useRef<{ x: number; y: number } | null>(null)
  const reasonId = useId()

  const layered = !policy.saver && !layerFailed
  const pointerTilt = policy.pointerTilt && tiltAllowed && layered
  const deviceTilt = policy.deviceTilt && tiltAllowed && layered && active
  // Touch hero: a gentle idle sway, run by the compositor (CSS) rather than JavaScript.
  const sway = variant === 'hero' && policy.touch && !policy.reduced && layered && active
  const lifted = (hovered || focused) && !policy.reduced
  // The driver is needed once there is something to animate; until then the card is static.
  const wanted = lifted || deviceTilt

  useEffect(() => {
    if (!wanted || driver) return
    let live = true
    void loadPosterTilt()
      .then((mod) => {
        const plane = planeRef.current
        const shadow = shadowRef.current
        if (!live || !plane || !shadow) return
        setDriver(mod.attachTilt({ plane, shadow, glare: glareRef.current, rim: rimRef.current }))
      })
      // Offline or a failed chunk: the card stays usable, just without motion.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [wanted, driver])

  useEffect(() => () => driver?.destroy(), [driver])

  useEffect(() => {
    driver?.lift(lifted, lifted && policy.pointerTilt)
  }, [driver, lifted, policy.pointerTilt])

  useEffect(() => {
    if (!driver) return
    const point = lastPoint.current
    if (hovered && pointerTilt && point) driver.point(point.x, point.y)
    else driver.reset()
  }, [driver, hovered, pointerTilt])

  useEffect(() => {
    if (driver && deviceTilt) return driver.followDevice()
  }, [driver, deviceTilt])

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return
    // A card mounted under a resting pointer (the hero's rotation, a list re-render) gets
    // moves but no pointerenter: a move over it counts as hovering.
    if (!hovered) setHovered(true)
    if (!pointerTilt) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const point = {
      x: (e.clientX - rect.left) / rect.width - 0.5,
      y: (e.clientY - rect.top) / rect.height - 0.5,
    }
    lastPoint.current = point
    driver?.point(point.x, point.y)
  }

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) =>
    openInPlace(e, seed, onOpen, () => driver?.reset())

  const showActions = Boolean(onPlay || onToggleList || reason)
  const fail = () => setLayerFailed(true)

  return (
    <div
      ref={rootRef}
      data-morph-id={layoutId}
      data-variant={variant}
      data-layered={layered ? 'true' : 'false'}
      className={posterRootClass(spec, variant, className)}
      style={{ perspective: 900 }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch') return
        setHovered(true)
        onPointerMove(e)
      }}
      onPointerLeave={() => {
        lastPoint.current = null
        setHovered(false)
      }}
      onPointerMove={onPointerMove}
      // Keyboard focus lifts the card (spec 5.1); the focus a tap or click leaves does not.
      onFocus={(e) => setFocused(e.target.matches(':focus-visible'))}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      {/* Soft shadow beneath; drifts opposite the tilt. */}
      <div
        ref={shadowRef}
        aria-hidden="true"
        className="absolute inset-x-[10%] -bottom-3 h-6 rounded-full bg-black/80 blur-xl"
        style={{ transform: 'none' }}
      />

      <div
        className={`absolute inset-0 ${sway ? 'poster-sway' : ''}`}
        data-sway={sway ? 'true' : 'false'}
        style={{ transformStyle: 'preserve-3d' }}
      >
        <div
          ref={planeRef}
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
            sizes={sizes}
            onLayerFail={fail}
            glare={
              <div
                ref={glareRef}
                aria-hidden="true"
                className="poster-glare absolute inset-0"
                style={{ opacity: 0 }}
              />
            }
            rim={
              <div
                ref={rimRef}
                aria-hidden="true"
                className={`poster-rim pointer-events-none absolute inset-0 ${POSTER_ROUNDED}`}
                style={{ opacity: 0 }}
              />
            }
          />
          <PosterFloating
            seed={seed}
            variant={variant}
            spec={spec}
            treatment={art.treatment}
            layered={layered}
            liveCount={liveCount}
            badges={posterBadges(isNew, rating, badges)}
            showActions={showActions}
            momentAt={momentAt}
            rank={rank}
          />
        </div>
      </div>

      <PosterLink
        seed={seed}
        href={href}
        onClick={handleClick}
        rank={rank}
        liveCount={liveCount}
        reason={reason}
        reasonId={reasonId}
      />
      <PosterExtras
        seed={seed}
        variant={variant}
        reason={reason}
        reasonId={reasonId}
        showActions={showActions}
        onPlay={onPlay}
        onToggleList={onToggleList}
        inList={inList}
        reactionLevel={reactionLevel}
        animateMeter={!policy.reduced}
        progress={progress}
      />
    </div>
  )
}
