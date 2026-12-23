'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'

import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import {
  FRAME_COUNT,
  FRAME_H,
  FRAME_W,
  frameUrl,
  type JourneyId,
  STILL_COUNT,
  stillUrl,
} from '@/lib/journeys/frames'

export interface JourneySection {
  kicker?: string
  heading: string
  body: string
}

/** Loads frames sparse-first (every 16th, then 8th, …) so any scroll position soon has one near. */
const loadOrder = () => {
  const seen = new Set<number>()
  const order: number[] = []
  for (const stride of [16, 8, 4, 2, 1]) {
    for (let i = 0; i < FRAME_COUNT; i += stride) {
      if (!seen.has(i)) {
        seen.add(i)
        order.push(i)
      }
    }
  }
  if (!seen.has(FRAME_COUNT - 1)) order.push(FRAME_COUNT - 1)
  return order
}

/**
 * One continuous journey scrubbed by scroll (spec 9): 0–100% of the section is 0–8 s, and it
 * reverses on the way back up. Frames draw on a canvas; Data Saver, slow networks and reduced
 * motion get a few stills that cross-fade instead. Frame 1 is a real <img>, so it can be the LCP.
 */
export function ScrollJourney({
  id,
  label,
  sections,
  priority = false,
  end,
}: {
  id: JourneyId
  label: string
  sections: JourneySection[]
  priority?: boolean
  end?: ReactNode
}) {
  const { reduced, saver } = useMotionPolicy()
  const stills = reduced || saver
  const root = useRef<HTMLElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [progress, setProgress] = useState(0)
  const [near, setNear] = useState(false)
  const frames = useRef<(HTMLImageElement | null)[]>([])
  const first = useRef<HTMLImageElement>(null)

  // Progress from scroll, at most once per animation frame, only while the journey is near.
  useEffect(() => {
    const el = root.current
    if (!el) return
    let raf = 0
    const measure = () => {
      raf = 0
      const r = el.getBoundingClientRect()
      const span = r.height - window.innerHeight
      setProgress(span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }
    const io = new IntersectionObserver(([e]) => setNear(Boolean(e?.isIntersecting)), {
      rootMargin: '100% 0px',
    })
    io.observe(el)
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    raf = requestAnimationFrame(measure)
    return () => {
      io.disconnect()
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      cancelAnimationFrame(raf)
    }
  }, [])

  // Full mode: fetch frames progressively once the journey comes near.
  useEffect(() => {
    if (stills || !near) return
    let cancelled = false
    const queue = loadOrder().filter((i) => !frames.current[i])
    const next = () => {
      const i = queue.shift()
      if (i === undefined || cancelled) return
      const img = new Image()
      img.decoding = 'async'
      img.src = frameUrl(id, i)
      img
        .decode()
        .then(() => {
          frames.current[i] = img
        })
        .catch(() => undefined)
        .finally(next)
    }
    // A few requests at once: enough to fill gaps quickly without crowding the page.
    for (let k = 0; k < 4; k++) next()
    return () => {
      cancelled = true
    }
  }, [id, near, stills])

  // Draw the loaded frame nearest the scroll position.
  useEffect(() => {
    if (stills) return
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    const target = Math.round(progress * (FRAME_COUNT - 1))
    let img: HTMLImageElement | null = null
    for (let d = 0; d < FRAME_COUNT && !img; d++) {
      img = frames.current[target - d] ?? frames.current[target + d] ?? null
    }
    if (!img) return
    const dpr = Math.min(1.5, window.devicePixelRatio || 1)
    const w = Math.round(c.clientWidth * dpr)
    const h = Math.round(c.clientHeight * dpr)
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }
    const scale = Math.max(w / FRAME_W, h / FRAME_H)
    const dw = FRAME_W * scale
    const dh = FRAME_H * scale
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
    // The canvas now shows a frame: hide the first-frame image under it.
    if (first.current) first.current.style.visibility = 'hidden'
  }, [progress, stills])

  const still = progress * (STILL_COUNT - 1)
  const active = Math.min(sections.length - 1, Math.floor(progress * sections.length))

  return (
    <section
      ref={root}
      aria-label={label}
      data-testid={`journey-${id}`}
      data-mode={stills ? 'stills' : 'frames'}
      className="relative"
      style={{ height: `${(sections.length + 1) * 100}dvh` }}
    >
      <div className="sticky top-0 h-dvh overflow-hidden" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- frame 1, the LCP candidate */}
        <img
          src={frameUrl(id, 0)}
          width={FRAME_W}
          height={FRAME_H}
          alt=""
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          ref={first}
          className={`absolute inset-0 size-full object-cover ${stills ? 'invisible' : ''}`}
        />
        {stills ? (
          Array.from({ length: STILL_COUNT }, (_, i) => {
            const opacity = Math.max(0, 1 - Math.abs(still - i))
            return opacity > 0 || i === 0 ? (
              // eslint-disable-next-line @next/next/no-img-element -- crossfading stills
              <img
                key={i}
                src={stillUrl(id, i)}
                width={640}
                height={360}
                alt=""
                loading={i < 2 ? 'eager' : 'lazy'}
                style={{ opacity: i === 0 && still === 0 ? 1 : opacity }}
                className="absolute inset-0 size-full object-cover transition-opacity duration-300"
              />
            ) : null
          })
        ) : (
          <canvas ref={canvas} className="absolute inset-0 size-full" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/10 to-black/50" />
      </div>
      <div className="relative -mt-[100dvh]">
        {sections.map((s, i) => (
          <div
            key={s.heading}
            className="page-gutter flex h-dvh items-end pb-[18dvh] md:items-center md:pb-0"
          >
            <div
              className={`max-w-xl transition-opacity duration-500 ${i === active ? 'opacity-100' : 'opacity-40'}`}
            >
              {s.kicker && (
                <p className="text-gold-text mb-2 text-sm font-semibold tracking-[0.2em] uppercase">
                  {s.kicker}
                </p>
              )}
              <h2 className="font-display text-4xl leading-tight font-extrabold text-balance md:text-6xl">
                {s.heading}
              </h2>
              <p className="text-text-2 mt-4 text-lg">{s.body}</p>
            </div>
          </div>
        ))}
        {end && <div className="page-gutter flex h-dvh items-center justify-center">{end}</div>}
      </div>
    </section>
  )
}
