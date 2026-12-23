// Placeholder frames for the four scroll journeys (spec 9), drawn as SVG from code so they are
// original and need no assets. scripts/export-journeys.mjs renders them to WebP at build time.
// The real frames come from the 8-second videos made from docs/MARKETING_VIDEO_PROMPTS.md.
import { rngFor } from '../art/random.ts'

export type JourneyId = 'frame-by-frame' | 'into-the-light' | 'the-tear' | 'one-pixel'

export const FRAME_COUNT = 96
export const STILL_COUNT = 12
export const FRAME_W = 960
export const FRAME_H = 540

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x))
/** 0→1 across [a, b]. */
const phase = (t: number, a: number, b: number) => clamp((t - a) / (b - a))
const ease = (x: number) => x * x * (3 - 2 * x)
const f = (n: number) => Math.round(n * 10) / 10

const ORB_STOPS = [
  [0, '#FFF3E2'],
  [0.18, '#F1D7A8'],
  [0.38, '#D4AF75'],
  [0.6, '#B5523A'],
  [0.82, '#B51224'],
  [1, '#3A0A10'],
] as const

const defs = `<defs>
<radialGradient id="orb" cx="42%" cy="38%" r="62%">${ORB_STOPS.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</radialGradient>
<radialGradient id="halo"><stop offset="0" stop-color="#F1D7A8" stop-opacity=".55"/><stop offset=".5" stop-color="#B5523A" stop-opacity=".18"/><stop offset="1" stop-color="#B51224" stop-opacity="0"/></radialGradient>
<radialGradient id="redlight"><stop offset="0" stop-color="#E0283C"/><stop offset=".6" stop-color="#B51224"/><stop offset="1" stop-color="#3A0A10"/></radialGradient>
<filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
</defs>`

function orb(cx: number, cy: number, r: number) {
  if (r <= 0.5) return ''
  return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 2.4)}" fill="url(#halo)"/><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="url(#orb)"/>`
}

const svg = (body: string, bg = '#090909') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${FRAME_W}" height="${FRAME_H}" viewBox="0 0 ${FRAME_W} ${FRAME_H}">${defs}<rect width="100%" height="100%" fill="${bg}"/>${body}</svg>`

// ---- Frame by Frame ----------------------------------------------------------------------------

function miniScene(kind: number, x: number, y: number, w: number, h: number): string {
  const rng = rngFor('fbf', String(kind))
  const id = `s${kind}`
  const skies: [string, string, string][] = [
    ['#F1A35B', '#B5523A', '#3A0A10'], // Lagos dusk
    ['#24343D', '#141C21', '#0B1115'], // rainy Seoul at night
    ['#5E8A4E', '#2F5D3A', '#0E1F14'], // painted forest
    ['#F0B44C', '#E0702D', '#B51224'], // dance, saffron
    ['#2A0B0F', '#130608', '#090909'], // neon boulevard
  ]
  const [a, b, c] = skies[kind]!
  let art = `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".6" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient><rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="url(#${id})"/>`
  if (kind === 0 || kind === 1 || kind === 4) {
    let bx = x
    while (bx < x + w) {
      const bw = w * (0.05 + rng() * 0.08)
      const bh = h * (0.2 + rng() * 0.45)
      art += `<rect x="${f(bx)}" y="${f(y + h - bh)}" width="${f(Math.min(bw, x + w - bx))}" height="${f(bh)}" fill="#090909" opacity=".85"/>`
      if (kind !== 0 && rng() > 0.5) {
        art += `<rect x="${f(bx + bw * 0.2)}" y="${f(y + h - bh + 6)}" width="${f(bw * 0.5)}" height="4" fill="${kind === 4 ? '#E0283C' : '#D4AF75'}"/>`
      }
      bx += bw
    }
  }
  if (kind === 0)
    art += `<circle cx="${f(x + w * 0.7)}" cy="${f(y + h * 0.42)}" r="${f(h * 0.12)}" fill="#FFF3E2" opacity=".9"/>`
  if (kind === 1) {
    for (let i = 0; i < 26; i++) {
      const rx = x + rng() * w
      const ry = y + rng() * h
      art += `<line x1="${f(rx)}" y1="${f(ry)}" x2="${f(rx - 4)}" y2="${f(ry + 14)}" stroke="#ADA79D" stroke-opacity=".35"/>`
    }
  }
  if (kind === 2) {
    for (let i = 0; i < 9; i++) {
      const tx = x + rng() * w
      const th = h * (0.35 + rng() * 0.4)
      art += `<polygon points="${f(tx)},${f(y + h - th)} ${f(tx - w * 0.06)},${f(y + h)} ${f(tx + w * 0.06)},${f(y + h)}" fill="#0E1F14"/>`
    }
    art += `<polygon points="${f(x + w * 0.3)},${f(y)} ${f(x + w * 0.42)},${f(y)} ${f(x + w * 0.62)},${f(y + h)} ${f(x + w * 0.44)},${f(y + h)}" fill="#E6CFA0" opacity=".18"/>`
  }
  if (kind === 3) {
    for (let i = 0; i < 30; i++) {
      art += `<circle cx="${f(x + rng() * w)}" cy="${f(y + rng() * h)}" r="${f(1.5 + rng() * 3)}" fill="${rng() > 0.5 ? '#FFF3E2' : '#D4AF75'}" opacity=".8"/>`
    }
    art += `<ellipse cx="${f(x + w * 0.5)}" cy="${f(y + h * 0.78)}" rx="${f(w * 0.08)}" ry="${f(h * 0.2)}" fill="#3A0A10"/>`
  }
  if (kind === 4) {
    art += `<rect x="${f(x + w * 0.1)}" y="${f(y + h * 0.3)}" width="${f(w * 0.8)}" height="3" fill="#E0283C" filter="url(#glow)"/><rect x="${f(x + w * 0.1)}" y="${f(y + h * 0.3)}" width="${f(w * 0.8)}" height="2" fill="#F06A76"/>`
  }
  return art
}

function frameByFrame(t: number): string {
  const W = FRAME_W
  const H = FRAME_H
  const strip = phase(t, 0, 0.72)
  const zoom = ease(phase(t, 0.72, 0.9))
  const end = ease(phase(t, 0.88, 1))
  const sh = H * 0.62
  const sy = (H - sh) / 2
  const fw = W * 0.56
  const gap = W * 0.08
  const total = 5 * (fw + gap)
  const ox = W * 0.22 - strip * (total - W * 0.66)
  let body = `<rect x="-10" y="${f(sy)}" width="${W + 20}" height="${f(sh)}" fill="#141414"/>`
  for (let i = 0; i < 5; i++) {
    const x = ox + i * (fw + gap)
    if (x > W || x + fw < 0) continue
    body += miniScene(i, x, sy + sh * 0.14, fw, sh * 0.72)
  }
  const hole = 22
  const pitch = 46
  const shift = -((strip * total) % pitch)
  for (let x = shift - pitch; x < W + pitch; x += pitch) {
    for (const hy of [sy + sh * 0.035, sy + sh * 0.965 - hole * 0.7]) {
      body += `<rect x="${f(x)}" y="${f(hy)}" width="${hole}" height="${f(hole * 0.7)}" rx="4" fill="#E6CFA0" opacity=".85"/>`
    }
  }
  const s = 1 + zoom * zoom * 40
  const cx = W / 2
  const cy = sy + sh * 0.035 + hole * 0.35
  const scene = `<g transform="translate(${f(cx)} ${f(cy)}) scale(${f(s)}) translate(${f(-cx)} ${f(-cy)})">${body}</g>`
  const red = `<rect width="100%" height="100%" fill="url(#redlight)" opacity="${f(clamp(zoom * 1.3 - 0.2))}"/>`
  return svg(scene + red + orb(W / 2, H / 2, end * H * 0.2))
}

// ---- Into the Light ----------------------------------------------------------------------------

function intoTheLight(t: number): string {
  const W = FRAME_W
  const H = FRAME_H
  const cx = W / 2
  const cy = H / 2
  const rng = rngFor('itl')
  const dust = Array.from({ length: 70 }, () => [rng(), rng(), rng()] as const)
  let body = ''
  const fil = phase(t, 0, 0.32)
  if (t < 0.34) {
    const s = 3.2 - 2.2 * ease(fil)
    let pts = ''
    for (let i = 0; i <= 40; i++) {
      const x = -120 + i * 6
      const y = Math.sin(i * 1.2) * 22
      pts += `${f(x)},${f(y)} `
    }
    body += `<g transform="translate(${cx} ${cy}) scale(${f(s)})" opacity="${f(1 - phase(t, 0.26, 0.34))}"><polyline points="${pts}" fill="none" stroke="#F1D7A8" stroke-width="5" filter="url(#glow)"/><polyline points="${pts}" fill="none" stroke="#FFF3E2" stroke-width="2"/></g>`
    body += `<circle cx="${cx}" cy="${cy}" r="${f(220 * s * 0.4)}" fill="url(#halo)" opacity=".7"/>`
  }
  const lens = phase(t, 0.24, 0.66)
  if (lens > 0 && lens < 1) {
    for (let i = 0; i < 9; i++) {
      const r = (i * 70 + lens * 900) % 900
      const col = i % 3 === 0 ? '#D4AF75' : i % 3 === 1 ? '#B5523A' : '#E6CFA0'
      body += `<circle cx="${cx}" cy="${cy}" r="${f(r)}" fill="none" stroke="${col}" stroke-width="${f(1 + r / 120)}" opacity="${f(0.6 * (1 - r / 900))}"/>`
    }
  }
  const beam = phase(t, 0.6, 0.86)
  const gather = ease(phase(t, 0.82, 1))
  if (beam > 0) {
    body += `<linearGradient id="beam" x1="0" x2="1"><stop offset="0" stop-color="#FFF3E2" stop-opacity=".7"/><stop offset="1" stop-color="#D4AF75" stop-opacity="0"/></linearGradient>`
    body += `<polygon points="0,${f(cy - 20)} 0,${f(cy + 20)} ${W},${f(H)} ${W},0" fill="url(#beam)" opacity="${f(clamp(beam * 1.5) * (1 - gather))}"/>`
  }
  if (t > 0.12) {
    for (const [a, b, c] of dust) {
      const x0 = a * W
      const y0 = b * H
      const x = x0 + (cx - x0) * gather
      const y = y0 + (cy - y0) * gather
      body += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(0.8 + c * 2)}" fill="${c > 0.6 ? '#FFF3E2' : '#E6CFA0'}" opacity="${f(0.3 + c * 0.6)}"/>`
    }
  }
  return svg(body + orb(cx, cy, gather * H * 0.2))
}

// ---- The Tear ----------------------------------------------------------------------------------

function theTear(t: number): string {
  const W = FRAME_W
  const H = FRAME_H
  const cx = W / 2
  const cy = H / 2
  let body = ''
  const eye = phase(t, 0, 0.32)
  if (t < 0.36) {
    const s = 1 + ease(eye) * 3.5
    const tear = `<ellipse cx="0" cy="0" rx="26" ry="34" fill="#F4F1EB" fill-opacity=".18" stroke="#E6CFA0" stroke-opacity=".6"/><rect x="-12" y="-14" width="24" height="15" rx="2" fill="#D4AF75" opacity=".9"/><circle cx="-9" cy="-18" r="4" fill="#FFF3E2"/>`
    body += `<g transform="translate(${cx} ${cy}) scale(${f(s)})">`
    body += `<path d="M-300,-20 Q0,-150 300,-20 Q0,110 -300,-20Z" fill="#1A0E08"/>`
    body += `<circle cx="0" cy="-30" r="70" fill="#3A0A10"/><circle cx="0" cy="-30" r="30" fill="#090909"/>`
    body += `<path d="M-300,-20 Q0,110 300,-20" fill="none" stroke="#2A1A12" stroke-width="10"/>`
    for (let i = 0; i < 18; i++) {
      const x = -240 + i * 28
      body += `<line x1="${x}" y1="${f(40 - Math.abs(x) / 8)}" x2="${x - 6}" y2="${f(58 - Math.abs(x) / 8)}" stroke="#090909" stroke-width="3"/>`
    }
    body += `<g transform="translate(30 50)">${tear}</g></g>`
    body = `<rect width="100%" height="100%" fill="#3B2418"/>` + body
  }
  const iris = phase(t, 0.3, 0.62)
  if (iris > 0 && t < 0.82) {
    const rng = rngFor('iris')
    const s = 1 + iris * 1.6
    let fibres = ''
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2 + iris * 0.4
      const r0 = 60 + rng() * 20
      const r1 = 230 + rng() * 60
      const col = rng() > 0.5 ? '#D4AF75' : '#B5523A'
      fibres += `<line x1="${f(Math.cos(a) * r0)}" y1="${f(Math.sin(a) * r0)}" x2="${f(Math.cos(a) * r1)}" y2="${f(Math.sin(a) * r1)}" stroke="${col}" stroke-width="${f(1 + rng() * 2)}" opacity=".8"/>`
    }
    const pupil = 60 + ease(phase(t, 0.6, 0.8)) * 700
    body += `<g transform="translate(${cx} ${cy}) scale(${f(s)})" opacity="${f(clamp(iris * 3))}"><circle r="300" fill="#3A0A10"/>${fibres}<circle r="${f(pupil / s)}" fill="#090909"/></g>`
  }
  const hall = ease(phase(t, 0.78, 1))
  if (hall > 0) {
    const rng = rngFor('phones')
    let phones = ''
    for (let row = 0; row < 7; row++) {
      const y = H * 0.45 + row * 38
      const n = 10 + row * 3
      for (let i = 0; i < n; i++) {
        if (rng() > 0.55) continue
        const x = W * 0.5 + (i - n / 2) * (W / n) + rng() * 8
        phones += `<rect x="${f(x)}" y="${f(y)}" width="${f(5 + row)}" height="${f(8 + row * 1.4)}" rx="1.5" fill="${rng() > 0.4 ? '#F4F1EB' : '#E6CFA0'}" opacity="${f(0.6 + rng() * 0.4)}"/>`
      }
    }
    body += `<g opacity="${f(hall)}"><rect width="100%" height="100%" fill="#090909"/><rect x="${f(W * 0.2)}" y="${f(H * 0.08)}" width="${f(W * 0.6)}" height="${f(H * 0.26)}" fill="#B51224" opacity=".55"/><rect x="${f(W * 0.2)}" y="${f(H * 0.08)}" width="${f(W * 0.6)}" height="${f(H * 0.26)}" fill="#B51224" filter="url(#glow)" opacity=".5"/>${phones}</g>`
  }
  return svg(body)
}

// ---- One Pixel ---------------------------------------------------------------------------------

function onePixel(t: number): string {
  const W = FRAME_W
  const H = FRAME_H
  const cx = W / 2
  const cy = H / 2
  let body = ''
  const phone = phase(t, 0, 0.24)
  if (t < 0.26) {
    const s = 1 + ease(phone) * 6
    body += `<g transform="translate(${cx} ${cy}) scale(${f(s)})"><rect x="-90" y="-180" width="180" height="360" rx="26" fill="#1B1B1B" stroke="#3A3A3A" stroke-width="3"/><rect x="-80" y="-165" width="160" height="330" rx="16" fill="#262626"/><rect x="-80" y="-165" width="160" height="200" rx="16" fill="#B51224" opacity=".55"/><ellipse cx="30" cy="80" rx="34" ry="46" fill="#8A5A3C"/><ellipse cx="22" cy="58" rx="16" ry="12" fill="#A87452" opacity=".8"/></g>`
  }
  const px = phase(t, 0.18, 0.52)
  if (px > 0 && t < 0.62) {
    const s = 1 + px * px * 14
    let grid = ''
    const cell = 30
    for (let gx = -6; gx <= 6; gx++) {
      for (let gy = -4; gy <= 4; gy++) {
        const x = gx * cell
        const y = gy * cell
        grid += `<rect x="${x + 2}" y="${y + 2}" width="7" height="26" fill="#E0283C"/><rect x="${x + 11}" y="${y + 2}" width="7" height="26" fill="#3FAE6A"/><rect x="${x + 20}" y="${y + 2}" width="7" height="26" fill="#3C7BD9"/>`
      }
    }
    body += `<g transform="translate(${cx - 15 * s} ${cy - 15 * s}) scale(${f(s)})" opacity="${f(clamp(px * 4) * (1 - phase(t, 0.55, 0.62)))}">${grid}</g>`
  }
  const flow = phase(t, 0.5, 0.82)
  if (flow > 0 && t < 0.9) {
    const rng = rngFor('streams')
    let lines = ''
    for (let i = 0; i < 40; i++) {
      const y = rng() * H
      const len = 80 + rng() * 260
      const speed = 0.5 + rng()
      const x = ((rng() * W + t * 4000 * speed) % (W + len)) - len
      // The streams stutter in the first half, then flow (the point of the page).
      const on = flow > 0.5 || rngFor('flicker', String(i), String(Math.floor(t * 96)))() > 0.4
      if (!on) continue
      lines += `<rect x="${f(x)}" y="${f(y)}" width="${f(len)}" height="${f(1.5 + rng() * 2.5)}" rx="2" fill="${rng() > 0.5 ? '#E0283C' : '#D4AF75'}" opacity=".8"/>`
    }
    body += `<g opacity="${f(clamp(flow * 4) * (1 - phase(t, 0.82, 0.9)))}">${lines}</g>`
  }
  const city = ease(phase(t, 0.8, 1))
  if (city > 0) {
    const rng = rngFor('city')
    let sky = `<linearGradient id="sunset" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3A0A10"/><stop offset=".45" stop-color="#B5523A"/><stop offset=".75" stop-color="#D4AF75"/><stop offset="1" stop-color="#FFF3E2"/></linearGradient><rect width="100%" height="100%" fill="url(#sunset)"/>`
    sky += orb(W * 0.62, H * 0.66, H * 0.11)
    let bx = 0
    while (bx < W) {
      const bw = 24 + rng() * 60
      const bh = 60 + rng() * 200
      sky += `<rect x="${f(bx)}" y="${f(H - bh)}" width="${f(bw)}" height="${f(bh)}" fill="#090909"/>`
      bx += bw
    }
    body += `<g opacity="${f(city)}">${sky}</g>`
  }
  return svg(body)
}

const RENDERERS: Record<JourneyId, (t: number) => string> = {
  'frame-by-frame': frameByFrame,
  'into-the-light': intoTheLight,
  'the-tear': theTear,
  'one-pixel': onePixel,
}

/** One frame at time t (0 → 1) of a journey, as SVG. */
export function renderJourneyFrame(id: JourneyId, t: number): string {
  return RENDERERS[id](clamp(t))
}

export const JOURNEY_IDS = Object.keys(RENDERERS) as JourneyId[]
export const frameUrl = (id: JourneyId, i: number) =>
  `/journeys/${id}/f${String(i).padStart(3, '0')}.webp`
export const stillUrl = (id: JourneyId, i: number) =>
  `/journeys/${id}/s${String(i).padStart(2, '0')}.webp`
