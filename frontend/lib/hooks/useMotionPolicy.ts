'use client'

import { useEffect, useSyncExternalStore } from 'react'

import {
  canUseWebGLScene,
  detectWebGL2,
  getConnection,
  networkSuggestsSaver,
} from '@/lib/capabilities'
import { useMediaQuery } from '@/lib/hooks/useMediaQuery'
import { rehydratePreferences, usePreferences } from '@/lib/store/preferences'

function subscribeConnection(notify: () => void) {
  const conn = getConnection()
  conn?.addEventListener('change', notify)
  return () => conn?.removeEventListener('change', notify)
}

/** True when the browser asks to save data (Data Saver on, or a 2G-class connection). */
export function useNetworkSaverHint(): boolean {
  return useSyncExternalStore(
    subscribeConnection,
    () => networkSuggestsSaver(getConnection()),
    () => false,
  )
}

export interface MotionPolicy {
  /** No tilt, particles, auto-rotate or autoplay; transitions become fades. */
  reduced: boolean
  /** Data Saver in effect: smaller art, no autoplay, no motion extras. */
  saver: boolean
  /** Pointer-reactive tilt is allowed (fine pointer with hover, motion allowed). */
  pointerTilt: boolean
  /** Touch device: no hover tilt; optional device-orientation tilt. */
  touch: boolean
  /** User opted into device-orientation tilt (touch only). */
  deviceTilt: boolean
}

/**
 * One place that decides how much motion and data a component may use, combining the OS
 * reduced-motion setting, the user's own preferences and the network's Data Saver hint.
 */
export function useMotionPolicy(): MotionPolicy {
  useEffect(rehydratePreferences, [])
  const osReduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const finePointer = useMediaQuery('(hover: hover) and (pointer: fine)')
  const coarse = useMediaQuery('(pointer: coarse)')
  const saverHint = useNetworkSaverHint()
  const dataMode = usePreferences((s) => s.dataMode)
  const userReduced = usePreferences((s) => s.reduceMotion)
  const deviceTilt = usePreferences((s) => s.deviceTilt)

  const saver = dataMode === 'saver' || (dataMode === 'auto' && saverHint)
  const reduced = osReduced || userReduced || saver
  return {
    reduced,
    saver,
    pointerTilt: finePointer && !reduced,
    touch: coarse && !finePointer,
    deviceTilt: deviceTilt && coarse && !reduced,
  }
}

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
