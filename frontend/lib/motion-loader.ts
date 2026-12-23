import type motionFeatures from '@/lib/motion-features'

// Loads Framer Motion's animation features on demand and remembers them. Kept apart from
// MotionRoot (which imports Framer) so a first-route component can start the download early
// without bundling Framer itself (D-035).

export type MotionFeatures = typeof motionFeatures

let loaded: MotionFeatures | undefined

export function loadedMotionFeatures(): MotionFeatures | undefined {
  return loaded
}

export function loadMotionFeatures(): Promise<MotionFeatures> {
  return import('@/lib/motion-features').then((mod) => {
    loaded = mod.default
    return mod.default
  })
}
