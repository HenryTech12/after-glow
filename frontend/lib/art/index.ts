import { PALETTES, PALETTE_NAMES } from './palettes.ts'
import { pick, rngFor } from './random.ts'
import { DIMENSIONS, SCENE_KINDS, SUBJECT_KINDS, renderSvg } from './render.ts'
import type { ArtDescriptor, ArtSeed, Aspect, LayerName } from './types.ts'

export type {
  ArtDescriptor,
  ArtSeed,
  Aspect,
  LayerName,
  Palette,
  SceneKind,
  SubjectKind,
  TitleTreatment,
} from './types.ts'
export { PALETTES, PALETTE_NAMES } from './palettes.ts'
export { hashString, rngFor } from './random.ts'
export { DIMENSIONS, SCENE_KINDS, SUBJECT_KINDS, renderSvg } from './render.ts'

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

/** Stable art direction for a title: same seed, same artwork, on every build and device. */
export function describeArt(seed: ArtSeed): ArtDescriptor {
  const rng = rngFor(seed.slug, 'describe')
  const paletteName =
    seed.palette && PALETTES[seed.palette] ? seed.palette : pick(rng, PALETTE_NAMES)
  const palette = PALETTES[paletteName]
  if (!palette) throw new Error(`Unknown palette ${paletteName}`)
  const scene = seed.scene ?? pick(rng, SCENE_KINDS)
  const subject = seed.subject ?? pick(rng, SUBJECT_KINDS)
  const uppercase = rng() < 0.45
  return {
    slug: seed.slug,
    title: seed.title,
    kicker: seed.kicker,
    scene,
    subject,
    paletteName,
    palette,
    treatment: {
      weight: seed.title.length <= 16 ? 800 : 600,
      uppercase,
      align: rng() < 0.5 ? 'start' : 'center',
      tracking: uppercase ? 0.04 : -0.01,
      color: palette.text,
      accent: palette.glow,
    },
  }
}

export function aspectSize(aspect: Aspect) {
  return DIMENSIONS[aspect]
}

export function renderScene(d: ArtDescriptor, aspect: Aspect): string {
  return renderSvg(d, aspect, SCENE_LAYERS)
}
