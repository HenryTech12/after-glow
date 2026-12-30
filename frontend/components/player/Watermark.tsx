'use client'

import { useEffect, useState } from 'react'

import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

/** Where the code sits, as fractions of the free space: corners and edges, never the centre. */
const SPOTS: ReadonlyArray<readonly [number, number]> = [
  [0.08, 0.1],
  [0.72, 0.14],
  [0.86, 0.62],
  [0.18, 0.78],
  [0.5, 0.06],
  [0.06, 0.46],
  [0.62, 0.84],
  [0.9, 0.32],
]
const MOVE_MS = 24_000
const STILL_MS = 60_000

function seedOf(code: string): number {
  let h = 0
  for (const c of code) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h
}

/**
 * The session watermark (D-122): a faint code that drifts slowly over the picture during a
 * premiere or on a title its producer protects. It is decorative to assistive technology
 * (aria-hidden), never takes a pointer, and moves only with transform; with reduced motion it
 * stays put and changes place once a minute without sliding.
 */
export default function Watermark({ code }: { code: string }) {
  // The OS setting, the viewer's own reduce-motion choice and Data Saver all hold it still.
  const still = useMotionPolicy().reduced
  const [step, setStep] = useState(() => seedOf(code) % SPOTS.length)

  useEffect(() => {
    const every = still ? STILL_MS : MOVE_MS
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setStep((s) => (s + 3) % SPOTS.length)
    }, every)
    return () => window.clearInterval(id)
  }, [still])

  const [x, y] = SPOTS[step] ?? [0.08, 0.1]
  return (
    <div
      aria-hidden="true"
      className="[container-type:size] pointer-events-none absolute inset-0 z-[1] overflow-hidden"
    >
      <span
        data-testid="watermark"
        className="absolute top-0 left-0 font-mono text-[clamp(11px,1.6vw,18px)] tracking-[0.2em] text-white/25 [text-shadow:0_0_2px_rgb(0_0_0/0.5)]"
        style={{
          transform: `translate(calc(${x * 100}cqw - ${x * 100}%), calc(${y * 100}cqh - ${y * 100}%))`,
          transition: still ? 'none' : `transform ${MOVE_MS - 2000}ms linear`,
        }}
      >
        {code}
      </span>
    </div>
  )
}
