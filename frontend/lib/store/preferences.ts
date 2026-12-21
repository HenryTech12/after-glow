'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

/** Data modes from the spec (section 6). Auto follows the browser's Data Saver hint. */
export const DATA_MODES = ['auto', 'saver', 'standard', 'high', 'best'] as const
export type DataMode = (typeof DATA_MODES)[number]

export const DATA_MODE_LABELS: Record<DataMode, string> = {
  auto: 'Auto',
  saver: 'Data Saver',
  standard: 'Standard',
  high: 'High Quality',
  best: 'Best Available',
}

export interface PreferencesState {
  dataMode: DataMode
  /** Reduce motion even when the operating system does not ask for it. */
  reduceMotion: boolean
  /** Tilt artwork with the phone's motion sensors (touch devices, opt-in). */
  deviceTilt: boolean
  setDataMode: (mode: DataMode) => void
  setReduceMotion: (value: boolean) => void
  setDeviceTilt: (value: boolean) => void
}

/**
 * Device-local UI preferences. Signed-in settings sync to the API in a later increment; this
 * store keeps working for guests. Hydration is manual (skipHydration) so server and first
 * client render agree; see rehydratePreferences.
 */
export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      dataMode: 'auto',
      reduceMotion: false,
      deviceTilt: false,
      setDataMode: (dataMode) => set({ dataMode }),
      setReduceMotion: (reduceMotion) => set({ reduceMotion }),
      setDeviceTilt: (deviceTilt) => set({ deviceTilt }),
    }),
    {
      name: 'afterglow:preferences',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: ({ dataMode, reduceMotion, deviceTilt }) => ({
        dataMode,
        reduceMotion,
        deviceTilt,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<PreferencesState>
        return {
          ...current,
          dataMode: DATA_MODES.includes(p.dataMode as DataMode) ? (p.dataMode as DataMode) : 'auto',
          reduceMotion: p.reduceMotion === true,
          deviceTilt: p.deviceTilt === true,
        }
      },
    },
  ),
)

let hydrated = false
/** Loads saved preferences once per page, after the first render. */
export function rehydratePreferences() {
  if (hydrated || typeof window === 'undefined') return
  hydrated = true
  void usePreferences.persist.rehydrate()
}
