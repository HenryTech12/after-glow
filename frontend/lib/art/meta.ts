// Each title's art direction (palette, scene, title treatment) plus the sizes and URLs in
// urls.ts. The SVG drawing itself (render.ts) runs only at build time and in Studio, so client
// components import this module or urls.ts, not '@/lib/art' (D-066: /home headroom).
import { PALETTES, PALETTE_NAMES } from './palettes.ts'
import { pick, rngFor } from './random.ts'
import type { ArtDescriptor, ArtSeed } from './types.ts'
import { SCENE_KINDS, SUBJECT_KINDS } from './urls.ts'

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
export * from './urls.ts'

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
