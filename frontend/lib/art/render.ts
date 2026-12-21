import { between, pick, rngFor } from './random.ts'
import type { ArtDescriptor, Aspect, LayerName, SvgPart } from './types.ts'

export const DIMENSIONS: Record<Aspect, { width: number; height: number }> = {
  poster: { width: 400, height: 600 },
  backdrop: { width: 1600, height: 900 },
}

const n = (value: number) => Math.round(value * 10) / 10

interface Frame {
  w: number
  h: number
  horizon: number
  ground: number
  aspect: Aspect
}

function frameFor(aspect: Aspect): Frame {
  const { width: w, height: h } = DIMENSIONS[aspect]
  return {
    w,
    h,
    aspect,
    horizon: aspect === 'poster' ? h * 0.6 : h * 0.64,
    ground: aspect === 'poster' ? h * 0.9 : h * 0.93,
  }
}

/** Smooth ridge from the left edge to the right edge, closed to the bottom of the frame. */
function ridgePath(rng: () => number, f: Frame, baseY: number, amp: number, segments: number) {
  const points: Array<[number, number]> = []
  for (let i = 0; i <= segments; i += 1) {
    const x = (f.w * i) / segments
    points.push([x, baseY - amp * between(rng, 0.15, 1)])
  }
  const [first] = points
  if (!first) return ''
  let d = `M0 ${f.h} L0 ${n(first[1])}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i] as [number, number]
    const [x1, y1] = points[i + 1] as [number, number]
    d += ` Q${n(x0)} ${n(y0)} ${n((x0 + x1) / 2)} ${n((y0 + y1) / 2)}`
  }
  const last = points[points.length - 1] as [number, number]
  d += ` L${n(last[0])} ${n(last[1])} L${f.w} ${f.h} Z`
  return d
}

function sunGeometry(d: ArtDescriptor, f: Frame) {
  const rng = rngFor(d.slug, f.aspect, 'sun')
  const r = f.w * (f.aspect === 'poster' ? between(rng, 0.11, 0.16) : between(rng, 0.06, 0.09))
  return { cx: f.w * between(rng, 0.3, 0.7), cy: f.horizon - r * between(rng, 0.2, 0.9), r }
}

function skyLayer(d: ArtDescriptor, f: Frame): SvgPart {
  const p = d.palette
  const rng = rngFor(d.slug, f.aspect, 'sky')
  const sun = sunGeometry(d, f)
  let body = `<rect width="${f.w}" height="${f.h}" fill="url(#sky-g)"/>`
  if (p.night) {
    const count = f.aspect === 'poster' ? 40 : 90
    for (let i = 0; i < count; i += 1) {
      const x = n(rng() * f.w)
      const y = n(rng() * f.horizon * 0.8)
      body += `<circle cx="${x}" cy="${y}" r="${n(between(rng, 0.6, 1.8))}" fill="${p.sun}" opacity="${n(between(rng, 0.2, 0.8))}"/>`
    }
  }
  body += `<circle cx="${n(sun.cx)}" cy="${n(sun.cy)}" r="${n(sun.r * 3.2)}" fill="url(#sky-halo)"/>`
  body += `<circle cx="${n(sun.cx)}" cy="${n(sun.cy)}" r="${n(sun.r)}" fill="url(#sky-sun)"/>`
  if (d.scene === 'neon') {
    // Synth sun: dark bands across its lower half.
    for (let i = 0; i < 5; i += 1) {
      const y = sun.cy + sun.r * (0.1 + i * 0.18)
      body += `<rect x="${n(sun.cx - sun.r)}" y="${n(y)}" width="${n(sun.r * 2)}" height="${n(sun.r * (0.04 + i * 0.02))}" fill="${p.skyMid}"/>`
    }
  }
  const defs =
    `<linearGradient id="sky-g" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${p.skyTop}"/><stop offset="0.55" stop-color="${p.skyMid}"/>` +
    `<stop offset="1" stop-color="${p.skyBottom}"/></linearGradient>` +
    `<radialGradient id="sky-sun"><stop offset="0" stop-color="#fff8ee"/><stop offset="0.6" stop-color="${p.sun}"/>` +
    `<stop offset="1" stop-color="${p.glow}"/></radialGradient>` +
    `<radialGradient id="sky-halo"><stop offset="0" stop-color="${p.glow}" stop-opacity="0.55"/>` +
    `<stop offset="1" stop-color="${p.glow}" stop-opacity="0"/></radialGradient>`
  return { defs, body }
}

function skyline(rng: () => number, f: Frame, color: string, glow: string, tall: boolean): string {
  let x = -between(rng, 0, f.w * 0.04)
  let body = ''
  while (x < f.w) {
    const bw = f.w * between(rng, tall ? 0.07 : 0.04, tall ? 0.14 : 0.09)
    const bh = f.h * between(rng, tall ? 0.18 : 0.1, tall ? 0.42 : 0.26)
    const top = (tall ? f.ground : f.horizon) - bh
    body += `<rect x="${n(x)}" y="${n(top)}" width="${n(bw)}" height="${n(f.h - top)}" fill="${color}"/>`
    const cols = Math.max(1, Math.floor(bw / (f.w * 0.018)))
    const rows = Math.floor(bh / (f.h * 0.03))
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (rng() < (tall ? 0.12 : 0.2)) {
          const wx = x + (bw * (c + 0.3)) / cols
          const wy = top + f.h * 0.015 + r * f.h * 0.03
          body += `<rect x="${n(wx)}" y="${n(wy)}" width="${n(f.w * 0.006)}" height="${n(f.h * 0.01)}" fill="${glow}" opacity="${n(between(rng, 0.35, 0.85))}"/>`
        }
      }
    }
    x += bw + f.w * between(rng, 0, 0.012)
  }
  return body
}

function trees(rng: () => number, f: Frame, color: string, baseY: number, scale: number): string {
  let body = ''
  let x = -f.w * 0.02
  while (x < f.w * 1.02) {
    const th = f.h * scale * between(rng, 0.6, 1)
    const tw = th * 0.38
    for (let tier = 0; tier < 3; tier += 1) {
      const top = baseY - th + tier * th * 0.22
      const half = (tw / 2) * (0.55 + tier * 0.25)
      const bottom = top + th * 0.42
      body += `<path d="M${n(x)} ${n(top)} L${n(x + half)} ${n(bottom)} L${n(x - half)} ${n(bottom)} Z" fill="${color}"/>`
    }
    body += `<rect x="${n(x - tw * 0.05)}" y="${n(baseY - th * 0.15)}" width="${n(tw * 0.1)}" height="${n(f.h - baseY + th * 0.15)}" fill="${color}"/>`
    x += tw * between(rng, 0.5, 0.95)
  }
  return body
}

function farLayer(d: ArtDescriptor, f: Frame): SvgPart {
  const p = d.palette
  const rng = rngFor(d.slug, f.aspect, 'far')
  let body = ''
  switch (d.scene) {
    case 'city':
      body = skyline(rng, f, p.far, p.glow, false)
      break
    case 'forest':
      body =
        `<path d="${ridgePath(rng, f, f.horizon + f.h * 0.02, f.h * 0.08, 7)}" fill="${p.far}"/>` +
        trees(rng, f, p.far, f.horizon + f.h * 0.06, 0.16)
      break
    case 'sea':
      body = `<path d="${ridgePath(rng, f, f.horizon, f.h * 0.04, 5)}" fill="${p.far}" opacity="0.9"/>`
      break
    case 'desert':
      body = `<path d="${ridgePath(rng, f, f.horizon + f.h * 0.04, f.h * 0.05, 4)}" fill="${p.far}"/>`
      break
    case 'neon':
      body = skyline(rng, f, p.far, p.glow, false)
      break
    case 'hills':
      body = `<path d="${ridgePath(rng, f, f.horizon + f.h * 0.02, f.h * 0.14, 6)}" fill="${p.far}"/>`
      break
  }
  return { defs: '', body }
}

function nearLayer(d: ArtDescriptor, f: Frame): SvgPart {
  const p = d.palette
  const rng = rngFor(d.slug, f.aspect, 'near')
  const sun = sunGeometry(d, f)
  let defs = ''
  let body = ''
  switch (d.scene) {
    case 'city':
      body = skyline(rng, f, p.near, p.glow, true)
      break
    case 'forest':
      body = trees(rng, f, p.near, f.ground, 0.32)
      break
    case 'sea': {
      defs =
        `<linearGradient id="near-water" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0" stop-color="${p.skyBottom}" stop-opacity="0.85"/>` +
        `<stop offset="1" stop-color="${p.near}"/></linearGradient>`
      body = `<rect x="0" y="${n(f.horizon)}" width="${f.w}" height="${n(f.h - f.horizon)}" fill="url(#near-water)"/>`
      for (let i = 0; i < 14; i += 1) {
        const y = f.horizon + (f.h - f.horizon) * (i / 14) + f.h * 0.008
        const half = sun.r * (1.4 - i * 0.06) * between(rng, 0.6, 1.1)
        body += `<rect x="${n(sun.cx - half)}" y="${n(y)}" width="${n(half * 2)}" height="${n(f.h * 0.006)}" rx="2" fill="${p.glow}" opacity="${n(0.7 - i * 0.045)}"/>`
      }
      break
    }
    case 'desert':
      body =
        `<path d="${ridgePath(rng, f, f.ground - f.h * 0.06, f.h * 0.07, 3)}" fill="${p.near}" opacity="0.85"/>` +
        `<path d="${ridgePath(rng, f, f.ground, f.h * 0.05, 3)}" fill="${p.near}"/>`
      break
    case 'neon': {
      body = `<rect x="0" y="${n(f.horizon)}" width="${f.w}" height="${n(f.h - f.horizon)}" fill="${p.near}"/>`
      const vx = f.w / 2
      for (let i = -10; i <= 10; i += 1) {
        body += `<line x1="${n(vx)}" y1="${n(f.horizon)}" x2="${n(vx + i * f.w * 0.12)}" y2="${f.h}" stroke="${p.glow}" stroke-width="1.5" opacity="0.45"/>`
      }
      for (let i = 1; i <= 9; i += 1) {
        const y = f.horizon + (f.h - f.horizon) * (i / 9) ** 1.8
        body += `<line x1="0" y1="${n(y)}" x2="${f.w}" y2="${n(y)}" stroke="${p.glow}" stroke-width="1.5" opacity="0.45"/>`
      }
      break
    }
    case 'hills':
      body = `<path d="${ridgePath(rng, f, f.ground - f.h * 0.02, f.h * 0.12, 4)}" fill="${p.near}"/>`
      break
  }
  return { defs, body }
}

function figure(x: number, ground: number, h: number, raised = false): string {
  const r = h * 0.075
  const headY = ground - h + r
  const neck = headY + r * 1.2
  const sw = h * 0.26
  const hw = h * 0.2
  const waist = ground - h * 0.45
  let d =
    `M${n(x - sw / 2)} ${n(neck + h * 0.05)} Q${n(x - sw / 2)} ${n(neck)} ${n(x)} ${n(neck)} ` +
    `Q${n(x + sw / 2)} ${n(neck)} ${n(x + sw / 2)} ${n(neck + h * 0.05)} ` +
    `L${n(x + hw / 2)} ${n(waist)} L${n(x + hw * 0.45)} ${n(ground)} L${n(x + h * 0.02)} ${n(ground)} ` +
    `L${n(x)} ${n(ground - h * 0.4)} L${n(x - h * 0.02)} ${n(ground)} L${n(x - hw * 0.45)} ${n(ground)} ` +
    `L${n(x - hw / 2)} ${n(waist)} Z`
  if (raised) {
    // Arms up (dancer) and a flared skirt.
    d +=
      ` M${n(x - sw * 0.45)} ${n(neck + h * 0.06)} L${n(x - sw * 1.1)} ${n(headY - r * 2)} L${n(x - sw * 0.95)} ${n(headY - r * 2.3)} L${n(x - sw * 0.25)} ${n(neck + h * 0.04)} Z` +
      ` M${n(x + sw * 0.45)} ${n(neck + h * 0.06)} L${n(x + sw * 1.1)} ${n(headY - r * 2)} L${n(x + sw * 0.95)} ${n(headY - r * 2.3)} L${n(x + sw * 0.25)} ${n(neck + h * 0.04)} Z` +
      ` M${n(x - hw / 2)} ${n(waist)} L${n(x + hw / 2)} ${n(waist)} L${n(x + hw * 1.6)} ${n(ground - h * 0.12)} L${n(x - hw * 1.6)} ${n(ground - h * 0.12)} Z`
  }
  return `<circle cx="${n(x)}" cy="${n(headY)}" r="${n(r)}"/><path d="${d}"/>`
}

function subjectLayer(d: ArtDescriptor, f: Frame): SvgPart {
  const p = d.palette
  const rng = rngFor(d.slug, f.aspect, 'subject')
  const h = f.h * (f.aspect === 'poster' ? 0.4 : 0.46)
  const cx =
    f.w * between(rng, f.aspect === 'poster' ? 0.38 : 0.3, f.aspect === 'poster' ? 0.62 : 0.7)
  let shapes = ''
  switch (d.subject) {
    case 'lone':
      shapes = figure(cx, f.ground, h)
      break
    case 'pair':
      shapes = figure(cx - h * 0.16, f.ground, h) + figure(cx + h * 0.14, f.ground, h * 0.9)
      break
    case 'dancer':
      shapes = figure(cx, f.ground, h, true)
      break
    case 'rider': {
      const wr = h * 0.16
      const wheelY = f.ground - wr
      const back = cx - h * 0.38
      const front = cx + h * 0.38
      const spoke = n(h * 0.075)
      shapes =
        `<circle cx="${n(back)}" cy="${n(wheelY)}" r="${n(wr)}" fill="none" stroke="${p.subject}" stroke-width="${spoke}"/>` +
        `<circle cx="${n(front)}" cy="${n(wheelY)}" r="${n(wr)}" fill="none" stroke="${p.subject}" stroke-width="${spoke}"/>` +
        `<path d="M${n(back)} ${n(wheelY)} L${n(cx - h * 0.02)} ${n(wheelY - h * 0.15)} L${n(cx + h * 0.24)} ${n(wheelY - h * 0.17)} L${n(front)} ${n(wheelY)} L${n(cx + h * 0.12)} ${n(wheelY - h * 0.06)} L${n(cx - h * 0.06)} ${n(wheelY - h * 0.06)} Z"/>` +
        `<path d="M${n(cx + h * 0.24)} ${n(wheelY - h * 0.17)} L${n(cx + h * 0.3)} ${n(wheelY - h * 0.3)}" fill="none" stroke="${p.subject}" stroke-width="${spoke}" stroke-linecap="round"/>` +
        figure(cx - h * 0.04, wheelY - h * 0.2, h * 0.62)
      break
    }
    case 'crowd': {
      let x = -f.w * 0.02
      while (x < f.w * 1.02) {
        const s = f.h * between(rng, 0.05, 0.08)
        const base = f.h + s * 0.2
        shapes +=
          `<circle cx="${n(x)}" cy="${n(base - s * 1.55)}" r="${n(s * 0.42)}"/>` +
          `<path d="M${n(x - s)} ${n(base)} Q${n(x - s)} ${n(base - s * 1.1)} ${n(x)} ${n(base - s * 1.1)} Q${n(x + s)} ${n(base - s * 1.1)} ${n(x + s)} ${n(base)} Z"/>`
        x += s * between(rng, 1.3, 1.9)
      }
      break
    }
  }
  const body =
    `<g fill="${p.subject}" stroke="${p.glow}" stroke-opacity="0.45" stroke-width="${f.aspect === 'poster' ? 1.5 : 3}" stroke-linejoin="round">` +
    shapes +
    `</g>`
  return { defs: '', body }
}

const RENDERERS: Record<LayerName, (d: ArtDescriptor, f: Frame) => SvgPart> = {
  sky: skyLayer,
  far: farLayer,
  near: nearLayer,
  subject: subjectLayer,
}

export function renderPart(d: ArtDescriptor, aspect: Aspect, layer: LayerName): SvgPart {
  return RENDERERS[layer](d, frameFor(aspect))
}

/** A complete SVG document made of the given layers, bottom to top. */
export function renderSvg(d: ArtDescriptor, aspect: Aspect, layers: readonly LayerName[]): string {
  const { width, height } = DIMENSIONS[aspect]
  const parts = layers.map((layer) => renderPart(d, aspect, layer))
  const defs = parts.map((p) => p.defs).join('')
  const body = parts.map((p) => p.body).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice">` +
    (defs ? `<defs>${defs}</defs>` : '') +
    body +
    `</svg>`
  )
}

export const SCENE_KINDS = ['hills', 'city', 'sea', 'neon', 'desert', 'forest'] as const
export const SUBJECT_KINDS = ['lone', 'pair', 'rider', 'dancer', 'crowd'] as const
export { pick }
