'use client'

import { useEffect, useState } from 'react'

import type { ArtSeed, Aspect, Palette } from '@/lib/art'
import { RASTER_WIDTHS, aspectSize, rasterUrl } from '@/lib/art/urls'
import { brokenImageRef } from '@/lib/hooks/useBrokenImage'

export interface ArtImageProps {
  seed: ArtSeed
  aspect: Aspect
  /** The `sizes` attribute: how wide the image renders, so the browser picks 1x/2x/3x. */
  sizes: string
  /** Data Saver: only the smallest rendition is offered. */
  saver?: boolean
  /** LCP candidate: fetch first and do not lazy-load. Use on the first hero image only. */
  priority?: boolean
  className?: string
  /** Decorative when the title is already announced nearby. */
  decorative?: boolean
}

function srcSet(slug: string, aspect: Aspect, format: 'avif' | 'webp', saver: boolean) {
  const widths = saver ? RASTER_WIDTHS[aspect].slice(0, 1) : RASTER_WIDTHS[aspect]
  return widths.map((w) => `${rasterUrl(slug, aspect, w, format)} ${w}w`).join(', ')
}

/**
 * Pre-encoded AVIF/WebP artwork at 1x/2x/3x with reserved dimensions (no layout shift).
 * A palette gradient with the title replaces the image if it fails, so there are no broken
 * images. See docs/DECISIONS.md D-020 for why this is a <picture> and not next/image.
 */
export function ArtImage({
  seed,
  aspect,
  sizes,
  saver = false,
  priority = false,
  className = '',
  decorative = false,
}: ArtImageProps) {
  const [failed, setFailed] = useState(false)
  const { width, height } = aspectSize(aspect)
  const smallest = RASTER_WIDTHS[aspect][0]

  if (failed) {
    return <ArtFallback seed={seed} className={className} decorative={decorative} />
  }
  return (
    <picture>
      <source type="image/avif" srcSet={srcSet(seed.slug, aspect, 'avif', saver)} sizes={sizes} />
      <source type="image/webp" srcSet={srcSet(seed.slug, aspect, 'webp', saver)} sizes={sizes} />
      <img
        src={rasterUrl(seed.slug, aspect, smallest, 'webp')}
        width={width}
        height={height}
        alt={decorative ? '' : `${seed.title} artwork`}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : 'auto'}
        decoding={priority ? 'sync' : 'async'}
        draggable={false}
        ref={brokenImageRef(() => setFailed(true))}
        onError={() => setFailed(true)}
        className={className}
      />
    </picture>
  )
}

/** Gradient in the title's own palette, used whenever artwork cannot load. The palette table
 * loads only then, so it stays off every first paint (D-066); until it arrives, a neutral
 * gradient holds the same box. */
export function ArtFallback({
  seed,
  className = '',
  decorative = false,
}: {
  seed: ArtSeed
  className?: string
  decorative?: boolean
}) {
  const [palette, setPalette] = useState<Palette | null>(null)
  useEffect(() => {
    let live = true
    void import('@/lib/art/meta').then((m) => live && setPalette(m.describeArt(seed).palette))
    return () => {
      live = false
    }
  }, [seed])
  return (
    <div
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : `${seed.title} artwork`}
      aria-hidden={decorative || undefined}
      data-testid="art-fallback"
      className={`flex items-end p-3 ${className}`}
      style={{
        background: palette
          ? `linear-gradient(180deg, ${palette.skyTop}, ${palette.skyMid} 55%, ${palette.near})`
          : 'linear-gradient(180deg, #262626, #1B1B1B)',
      }}
    >
      <span
        className="font-display text-sm font-semibold"
        style={{ color: palette?.text ?? '#F4F1EB' }}
      >
        {seed.title}
      </span>
    </div>
  )
}
