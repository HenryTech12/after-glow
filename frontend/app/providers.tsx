'use client'

import { LazyMotion, MotionConfig } from 'framer-motion'
import type { ReactNode } from 'react'

const loadMotionFeatures = () => import('@/lib/motion-features').then((mod) => mod.default)

/**
 * Client-wide providers.
 * - MotionConfig honours the OS reduced-motion setting for every animation.
 * - LazyMotion (strict) keeps animation features out of the first-route bundle.
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={loadMotionFeatures} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  )
}
