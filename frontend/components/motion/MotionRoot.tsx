'use client'

import { LazyMotion, MotionConfig } from 'framer-motion'
import type { ReactNode } from 'react'

import type motionFeatures from '@/lib/motion-features'

type Features = typeof motionFeatures

let loaded: Features | undefined

/** Load the animation features ahead of mounting an island that needs them at once. */
export function loadMotionFeatures(): Promise<Features> {
  return import('@/lib/motion-features').then((mod) => {
    loaded = mod.default
    return mod.default
  })
}

/**
 * Motion context for one island of animated UI (D-035). Framer Motion is not in the root
 * providers, so routes and sections that do not animate never load it: each component tree
 * that renders `m.*` elements sits inside a MotionRoot.
 * - MotionConfig honours the OS reduced-motion setting.
 * - LazyMotion (strict) loads the animation features once; islands mounted after that get
 *   them synchronously, without an extra render.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loaded ?? loadMotionFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  )
}
