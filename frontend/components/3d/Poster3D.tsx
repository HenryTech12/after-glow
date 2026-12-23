'use client'

import { m, useSpring } from 'framer-motion'
import { type CSSProperties, type MouseEvent, useEffect, useId, useRef, useState } from 'react'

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
import { type ArtSeed, describeArt } from '@/lib/art'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useTilt } from '@/lib/hooks/useTilt'
import { useActive } from '@/lib/hooks/useVisibility'

export { POSTER_VARIANTS, formatCount, type Poster3DVariant } from '@/components/3d/poster-parts'

export interface Poster3DProps {
  seed: ArtSeed
  variant: Poster3DVariant
  /** Destination when opened (detail page). */
  href: string
  /** Called instead of navigating on a plain click, e.g. to open the detail modal in place. */
  onOpen?: (seed: ArtSeed) => void
  /** Shared-element id so the card can morph into the detail view. */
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
  const active = useActive(rootRef)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [layerFailed, setLayerFailed] = useState(false)
  const reasonId = useId()

  const layered = !policy.saver && !layerFailed
  const tilt = useTilt({
    pointer: policy.pointerTilt && tiltAllowed && layered,
    device: policy.deviceTilt && tiltAllowed && layered,
    active,
  })

  // Touch hero: a gentle idle sway, run by the compositor (CSS) rather than JavaScript.
  const sway = variant === 'hero' && policy.touch && !policy.reduced && layered && active
  const lifted = (hovered || focused) && !policy.reduced
  const scale = useSpring(1, { stiffness: 260, damping: 24 })
  const lightOpacity = useSpring(0, { stiffness: 200, damping: 26 })
  useEffect(() => {
    scale.set(lifted ? 1.06 : 1)
    lightOpacity.set(lifted && policy.pointerTilt ? 1 : 0)
  }, [lifted, policy.pointerTilt, scale, lightOpacity])

  const { reset } = tilt
  useEffect(() => {
    if (!hovered) reset()
  }, [hovered, reset])

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => openInPlace(e, seed, onOpen, reset)

  const showActions = Boolean(onPlay || onToggleList || reason)
  const fail = () => setLayerFailed(true)

  return (
    <m.div
      ref={rootRef}
      layoutId={layoutId}
      data-variant={variant}
      data-layered={layered ? 'true' : 'false'}
      className={posterRootClass(spec, variant, className)}
      style={{ perspective: 900 }}
      onPointerEnter={(e) => e.pointerType !== 'touch' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerMove={tilt.onPointerMove}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      {/* Soft shadow beneath; drifts opposite the tilt. */}
      <m.div
        aria-hidden="true"
        className="absolute inset-x-[10%] -bottom-3 h-6 rounded-full bg-black/80 blur-xl"
        style={{ x: tilt.shadowX, y: tilt.shadowY }}
      />

      <div
        className={`absolute inset-0 ${sway ? 'poster-sway' : ''}`}
        data-sway={sway ? 'true' : 'false'}
        style={{ transformStyle: 'preserve-3d' }}
      >
        <m.div
          data-testid="poster-plane"
          className="absolute inset-0"
          style={{
            rotateX: tilt.rotateX,
            rotateY: tilt.rotateY,
            scale,
            transformStyle: 'preserve-3d',
          }}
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
              <m.div
                aria-hidden="true"
                className="poster-glare absolute inset-0"
                style={
                  {
                    '--gx': tilt.glareX,
                    '--gy': tilt.glareY,
                    opacity: lightOpacity,
                  } as unknown as CSSProperties
                }
              />
            }
            rim={
              <m.div
                aria-hidden="true"
                className={`poster-rim pointer-events-none absolute inset-0 ${POSTER_ROUNDED}`}
                style={
                  { '--rim': tilt.rimAngle, opacity: lightOpacity } as unknown as CSSProperties
                }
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
        </m.div>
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
    </m.div>
  )
}
