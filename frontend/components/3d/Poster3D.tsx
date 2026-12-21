'use client'

import { m, useSpring } from 'framer-motion'
import Link from 'next/link'
import { type CSSProperties, type MouseEvent, useEffect, useId, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { RankNumeral } from '@/components/3d/RankNumeral'
import { type ArtSeed, type Aspect, describeArt, svgUrl } from '@/lib/art'
import { brokenImageRef } from '@/lib/hooks/useBrokenImage'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useTilt } from '@/lib/hooks/useTilt'
import { useActive } from '@/lib/hooks/useVisibility'

export type Poster3DVariant = 'card16x9' | 'poster2x3' | 'hero' | 'top10' | 'moment'

interface VariantSpec {
  aspect: Aspect
  ratio: string
  sizes: string
  titleSize: string
}

export const POSTER_VARIANTS: Record<Poster3DVariant, VariantSpec> = {
  card16x9: {
    aspect: 'backdrop',
    ratio: 'aspect-video',
    sizes: '(min-width: 1024px) 360px, (min-width: 640px) 45vw, 80vw',
    titleSize: 'text-lg',
  },
  poster2x3: {
    aspect: 'poster',
    ratio: 'aspect-[2/3]',
    sizes: '(min-width: 1024px) 200px, (min-width: 640px) 28vw, 42vw',
    titleSize: 'text-base',
  },
  hero: {
    aspect: 'poster',
    ratio: 'aspect-[2/3]',
    sizes: '(min-width: 1024px) 340px, 60vw',
    titleSize: 'text-base sm:text-xl lg:text-2xl',
  },
  top10: {
    aspect: 'poster',
    ratio: 'aspect-[2/3]',
    sizes: '(min-width: 1024px) 220px, 46vw',
    titleSize: 'text-base',
  },
  moment: {
    aspect: 'backdrop',
    ratio: 'aspect-video',
    sizes: '(min-width: 1024px) 360px, 80vw',
    titleSize: 'text-base',
  },
}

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

const BG_DEPTH = 'translateZ(-40px) scale(1.045)'
const FLOAT_DEPTH = 'translateZ(50px) scale(0.945)'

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

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onOpen || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    reset()
    onOpen(seed)
  }

  const label = `${rank ? `Number ${rank}: ` : ''}${seed.title}`
  const showActions = Boolean(onPlay || onToggleList || reason)
  const allBadges = [
    ...(isNew ? ['New'] : []),
    ...(rating !== undefined ? [`★ ${rating.toFixed(1)}`] : []),
    ...badges,
  ]
  const live = liveCount !== undefined && liveCount > 0
  const rounded = 'rounded-[var(--radius-md)]'

  return (
    <m.div
      ref={rootRef}
      layoutId={layoutId}
      data-variant={variant}
      data-layered={layered ? 'true' : 'false'}
      className={`group/poster relative ${spec.ratio} ${variant === 'top10' ? 'ml-[22%]' : ''} ${className}`}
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
          {layered ? (
            <>
              <div
                className={`absolute inset-0 overflow-hidden ${rounded} bg-surface`}
                style={{ transform: BG_DEPTH }}
              >
                {/* Layered SVG art is resolution independent; next/image adds nothing here. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={svgUrl(seed.slug, spec.aspect, 'bg')}
                  alt=""
                  draggable={false}
                  loading={priority ? 'eager' : 'lazy'}
                  fetchPriority={priority ? 'high' : 'auto'}
                  ref={brokenImageRef(() => setLayerFailed(true))}
                  onError={() => setLayerFailed(true)}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className={`absolute inset-0 overflow-hidden ${rounded}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={svgUrl(seed.slug, spec.aspect, 'subject')}
                  alt=""
                  draggable={false}
                  loading={priority ? 'eager' : 'lazy'}
                  ref={brokenImageRef(() => setLayerFailed(true))}
                  onError={() => setLayerFailed(true)}
                  className="h-full w-full object-cover"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/75 to-transparent"
                />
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
              </div>
              <m.div
                aria-hidden="true"
                className={`poster-rim pointer-events-none absolute inset-0 ${rounded}`}
                style={
                  { '--rim': tilt.rimAngle, opacity: lightOpacity } as unknown as CSSProperties
                }
              />
            </>
          ) : (
            <div className={`absolute inset-0 overflow-hidden ${rounded} bg-surface`}>
              <ArtImage
                seed={seed}
                aspect={spec.aspect}
                sizes={sizes ?? spec.sizes}
                saver={policy.saver}
                priority={priority}
                decorative
                className="h-full w-full object-cover"
              />
              <div
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/75 to-transparent"
              />
            </div>
          )}

          {/* Floating layer: title treatment and badges, nearest the viewer. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3"
            style={{ transform: layered ? FLOAT_DEPTH : undefined }}
          >
            <div className="flex flex-wrap items-start gap-1.5">
              {live ? (
                <span className="bg-live text-text inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold">
                  <span className="bg-text size-1.5 rounded-full" />
                  {variant === 'moment' ? 'LIVE' : formatCount(liveCount)}
                </span>
              ) : null}
              {allBadges.map((b) => (
                <span
                  key={b}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    b === 'New' ? 'bg-accent text-text' : 'text-text bg-black/60'
                  }`}
                >
                  {b}
                </span>
              ))}
            </div>
            <div
              className={`transition-opacity duration-(--dur-base) ${
                art.treatment.align === 'center' ? 'text-center' : 'text-left'
              } ${
                showActions
                  ? '[@media(hover:hover)]:group-focus-within/poster:opacity-0 [@media(hover:hover)]:group-hover/poster:opacity-0'
                  : ''
              }`}
              style={{ color: art.treatment.color }}
            >
              {seed.kicker && variant !== 'moment' ? (
                <p className="text-[10px] font-semibold tracking-[0.14em] uppercase opacity-80">
                  {seed.kicker}
                </p>
              ) : null}
              <p
                className={`font-display leading-tight ${spec.titleSize} drop-shadow-[0_2px_8px_rgb(0_0_0/0.8)] ${
                  art.treatment.uppercase ? 'uppercase' : ''
                }`}
                style={{
                  fontWeight: art.treatment.weight,
                  letterSpacing: `${art.treatment.tracking}em`,
                }}
              >
                {seed.title}
              </p>
              {variant === 'moment' && momentAt ? (
                <p className="text-gold-text mt-0.5 text-xs font-medium">at {momentAt}</p>
              ) : null}
            </div>
          </div>

          {variant === 'top10' && rank !== undefined ? (
            <div
              className="pointer-events-none absolute bottom-0 -left-[38%] w-[62%]"
              style={{ transform: layered ? 'translateZ(60px) scale(0.935)' : undefined }}
            >
              <RankNumeral rank={rank} className="w-full drop-shadow-[0_6px_14px_rgb(0_0_0/0.7)]" />
            </div>
          ) : null}
        </m.div>
      </div>

      {/* Flat 2D layer: link, actions, progress. Never transformed, so text stays crisp. */}
      <Link
        href={href}
        onClick={handleClick}
        aria-label={label}
        aria-describedby={reason ? reasonId : undefined}
        className={`absolute inset-0 z-10 ${rounded} focus-visible:outline-offset-4`}
        draggable={false}
      >
        {live ? <span className="sr-only">{`, ${liveCount} watching now`}</span> : null}
      </Link>

      {showActions ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col gap-2 rounded-b-[var(--radius-md)] bg-gradient-to-t from-black/95 via-black/80 to-transparent p-3 pt-10 opacity-0 transition-opacity duration-(--dur-base) group-focus-within/poster:opacity-100 group-hover/poster:opacity-100 [@media(pointer:coarse)]:hidden">
          <p
            aria-hidden="true"
            className="font-display text-text line-clamp-1 text-sm font-semibold"
          >
            {seed.title}
          </p>
          {reason ? (
            <p id={reasonId} className="text-text-2 line-clamp-1 text-xs">
              {reason}
            </p>
          ) : null}
          <div className="flex gap-2">
            {onPlay ? (
              <button
                type="button"
                onClick={() => onPlay(seed)}
                aria-label={`Play ${seed.title}`}
                className="bg-accent hover:bg-accent-hover text-text pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
                  <path d="M7 4.5v15l12.5-7.5z" />
                </svg>
                Play
              </button>
            ) : null}
            {onToggleList ? (
              <button
                type="button"
                onClick={() => onToggleList(seed)}
                aria-pressed={inList}
                className="text-text border-border-strong pointer-events-auto inline-flex size-11 items-center justify-center rounded-full border bg-black/60 hover:bg-black/80"
              >
                <span aria-hidden="true" className="text-lg leading-none">
                  {inList ? '✓' : '+'}
                </span>
                <span className="sr-only">
                  {inList ? `Remove ${seed.title} from My list` : `Add ${seed.title} to My list`}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {variant === 'moment' && reactionLevel !== undefined ? (
        <ReactionMeter level={reactionLevel} animate={!policy.reduced} />
      ) : null}

      {progress !== undefined && progress > 0 ? (
        <div
          role="progressbar"
          aria-label={`${seed.title} watched`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="absolute inset-x-3 bottom-2 z-20 h-1 overflow-hidden rounded-full bg-white/25 group-focus-within/poster:opacity-0 group-hover/poster:opacity-0"
        >
          <div
            className="bg-accent h-full rounded-full"
            style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }}
          />
        </div>
      ) : null}
    </m.div>
  )
}

function ReactionMeter({ level, animate }: { level: number; animate: boolean }) {
  const pct = Math.round(Math.min(1, Math.max(0, level)) * 100)
  return (
    <div className="pointer-events-none absolute inset-x-3 top-10 z-20">
      <div
        role="meter"
        aria-label="Live reactions"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 overflow-hidden rounded-full bg-white/20"
      >
        <div
          className={`from-accent to-gold h-full rounded-full bg-gradient-to-r ${
            animate ? 'reaction-pulse' : ''
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(n)
}
