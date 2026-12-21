'use client'

import { type CSSProperties, useRef } from 'react'

import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useActive } from '@/lib/hooks/useVisibility'

export type OrbState = 'idle' | 'listening' | 'speaking'

export interface OrbProps {
  /** Diameter in px. */
  size?: number
  state?: OrbState
  /** Show the waveform ring (Glow companion). */
  waveforms?: boolean
  className?: string
}

const BARS = 24

/**
 * The Afterglow orb in CSS (spec 4.3): red-to-gold sphere, halo, rotating inner light swirl,
 * twinkling stars and a gentle breath. Animations pause off-screen, in hidden tabs and under
 * reduced motion or Data Saver. Decorative: the surrounding UI states what Glow is doing.
 */
export function Orb({ size = 160, state = 'idle', waveforms = false, className = '' }: OrbProps) {
  const ref = useRef<HTMLDivElement>(null)
  const active = useActive(ref)
  const { reduced } = useMotionPolicy()
  const running = active && !reduced

  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="orb"
      data-state={state}
      data-running={running ? 'true' : 'false'}
      className={`orb-root relative inline-grid place-items-center ${className}`}
      style={{ width: size * (waveforms ? 1.7 : 1.3), height: size * (waveforms ? 1.7 : 1.3) }}
    >
      {waveforms ? (
        <div className="orb-waves absolute inset-0">
          {Array.from({ length: BARS }, (_, i) => (
            <span
              key={i}
              className="orb-wave"
              style={
                {
                  '--a': `${(360 / BARS) * i}deg`,
                  '--d': `-${size * 0.62}px`,
                  animationDelay: `${(-(i % 6) * 0.17).toFixed(2)}s`,
                } as CSSProperties
              }
            />
          ))}
        </div>
      ) : null}
      <div className="orb-stars absolute inset-0" />
      <div className="orb-sphere relative rounded-full" style={{ width: size, height: size }}>
        <div className="orb-swirl absolute inset-0 rounded-full" />
        <div className="orb-sheen absolute inset-0 rounded-full" />
      </div>
    </div>
  )
}
