// Artwork sizes and file URLs: no palettes, no drawing. Everything the first paint needs to
// show pre-rendered art, so it stays the smallest piece of the art kit (D-066).
import type { Aspect, LayerName } from './types.ts'

export const DIMENSIONS: Record<Aspect, { width: number; height: number }> = {
  poster: { width: 400, height: 600 },
  backdrop: { width: 1600, height: 900 },
}

export const SCENE_KINDS = ['hills', 'city', 'sea', 'neon', 'desert', 'forest'] as const
export const SUBJECT_KINDS = ['lone', 'pair', 'rider', 'dancer', 'crowd'] as const

/** Bump when the drawing changes so exported files are regenerated. */
export const ART_VERSION = 1

/** Raster widths exported at build time: 1x / 2x / 3x. */
export const RASTER_WIDTHS: Record<Aspect, readonly [number, number, number]> = {
  poster: [240, 480, 720],
  backdrop: [640, 1280, 1920],
}

export const RASTER_FORMATS = ['avif', 'webp'] as const
export type RasterFormat = (typeof RASTER_FORMATS)[number]

/** Layered SVG files per aspect, and the layers each one contains. */
export const SVG_FILES: Record<Aspect, Record<string, readonly LayerName[]>> = {
  poster: { bg: ['sky', 'far', 'near'], subject: ['subject'] },
  backdrop: {
    sky: ['sky'],
    far: ['far'],
    near: ['near'],
    bg: ['sky', 'far', 'near'],
    subject: ['subject'],
  },
}

/** Layers composited into the raster export (the full scene, no title text). */
export const SCENE_LAYERS: readonly LayerName[] = ['sky', 'far', 'near', 'subject']

export function svgUrl(slug: string, aspect: Aspect, file: string): string {
  return `/art/${slug}/${aspect}-${file}.svg`
}

export function rasterUrl(slug: string, aspect: Aspect, width: number, format: RasterFormat) {
  return `/art/${slug}/${aspect}-${width}.${format}`
}

export function aspectSize(aspect: Aspect) {
  return DIMENSIONS[aspect]
}
