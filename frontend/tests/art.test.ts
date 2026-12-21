import { describe, expect, it } from 'vitest'

import {
  type ArtSeed,
  type Aspect,
  PALETTES,
  RASTER_WIDTHS,
  SCENE_LAYERS,
  SVG_FILES,
  describeArt,
  rasterUrl,
  renderScene,
  renderSvg,
  svgUrl,
} from '@/lib/art'
import { SAMPLE_ART } from '@/lib/art/samples'

const ASPECTS: Aspect[] = ['poster', 'backdrop']

/** Hue (0–360) and saturation (0–1) of a #rgb / #rrggbb colour. */
function hueSat(hex: string): { h: number; s: number } {
  let v = hex.slice(1)
  if (v.length === 3) v = [...v].map((c) => c + c).join('')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const l = (max + min) / 2
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  return { h: (h + 360) % 360, s }
}

/** Purple/violet/magenta band, ignoring near-greys whose hue is meaningless. */
function isPurple(hex: string) {
  const { h, s } = hueSat(hex)
  return s > 0.12 && h >= 255 && h <= 330
}

function colours(svg: string): string[] {
  return [...svg.matchAll(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)].map((m) => m[0])
}

const randomSeeds: ArtSeed[] = Array.from({ length: 40 }, (_, i) => ({
  slug: `random-title-${i}`,
  title: `Random Title ${i}`,
}))

describe('procedural art', () => {
  it('is deterministic for a seed', () => {
    for (const seed of SAMPLE_ART) {
      expect(describeArt(seed)).toEqual(describeArt(seed))
      for (const aspect of ASPECTS) {
        const d = describeArt(seed)
        expect(renderScene(d, aspect)).toBe(renderScene(describeArt(seed), aspect))
      }
    }
  })

  it('gives different titles different artwork', () => {
    const scenes = new Set(randomSeeds.map((s) => renderScene(describeArt(s), 'poster')))
    expect(scenes.size).toBe(randomSeeds.length)
  })

  it('honours art direction from the seed', () => {
    const seed = SAMPLE_ART[0]!
    const d = describeArt(seed)
    expect(d.scene).toBe(seed.scene)
    expect(d.subject).toBe(seed.subject)
    expect(d.paletteName).toBe(seed.palette)
  })

  it('produces well-formed SVG for every layer file', () => {
    const parser = new DOMParser()
    for (const seed of [...SAMPLE_ART, ...randomSeeds.slice(0, 10)]) {
      const d = describeArt(seed)
      for (const aspect of ASPECTS) {
        for (const layers of Object.values(SVG_FILES[aspect])) {
          const doc = parser.parseFromString(renderSvg(d, aspect, layers), 'image/svg+xml')
          expect(doc.getElementsByTagName('parsererror')).toHaveLength(0)
          expect(doc.documentElement.getAttribute('viewBox')).toBeTruthy()
        }
      }
    }
  })

  it('uses no purple: palettes and every generated colour', () => {
    for (const [name, palette] of Object.entries(PALETTES)) {
      for (const value of Object.values(palette)) {
        if (typeof value === 'string') expect(isPurple(value), `${name} ${value}`).toBe(false)
      }
    }
    for (const seed of [...SAMPLE_ART, ...randomSeeds]) {
      for (const aspect of ASPECTS) {
        for (const c of colours(renderSvg(describeArt(seed), aspect, SCENE_LAYERS))) {
          expect(isPurple(c), `${seed.slug} ${c}`).toBe(false)
        }
      }
    }
  })

  it('the purple check itself catches purple', () => {
    expect(isPurple('#7b2cbf')).toBe(true)
    expect(isPurple('#c026d3')).toBe(true)
    expect(isPurple('#b51224')).toBe(false)
    expect(isPurple('#d4af75')).toBe(false)
  })

  it('builds stable public URLs for layers and renditions', () => {
    expect(svgUrl('okada-kings', 'poster', 'bg')).toBe('/art/okada-kings/poster-bg.svg')
    expect(rasterUrl('okada-kings', 'backdrop', 1280, 'avif')).toBe(
      '/art/okada-kings/backdrop-1280.avif',
    )
    expect(RASTER_WIDTHS.poster).toEqual([240, 480, 720])
  })
})
