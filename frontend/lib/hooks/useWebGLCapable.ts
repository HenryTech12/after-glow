'use client'

import { useSyncExternalStore } from 'react'

import { canUseWebGLScene, detectWebGL2 } from '@/lib/capabilities'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

// Separate from useMotionPolicy so components that only need the motion policy (the hero, the
// cards) do not bundle the WebGL and hardware probes (D-035).

let hardwareCache: boolean | undefined
function hardwareCapable(): boolean {
  if (hardwareCache === undefined) {
    const nav = navigator as Navigator & { deviceMemory?: number }
    hardwareCache = canUseWebGLScene({
      reducedMotion: false,
      dataSaver: false,
      deviceMemory: nav.deviceMemory,
      hardwareConcurrency: nav.hardwareConcurrency,
      webgl2: detectWebGL2(),
    })
  }
  return hardwareCache
}
const noopSubscribe = () => () => {}

/** Whether this device may run a lazy-loaded WebGL scene (spec 5.5). False on the server. */
export function useWebGLCapable(): boolean {
  const { reduced, saver } = useMotionPolicy()
  const hardware = useSyncExternalStore(noopSubscribe, hardwareCapable, () => false)
  return hardware && !reduced && !saver
}
