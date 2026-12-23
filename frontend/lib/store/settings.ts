'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

// Device playback, subtitle and language settings (spec 8.15). Kept apart from
// lib/store/preferences (data mode, motion), which Home's first paint loads: only the player,
// trailers and the Settings page load this one. Signed-in or not, they apply to this device.

export const CAPTION_SIZES = ['default', 'large', 'larger'] as const
export type CaptionSize = (typeof CAPTION_SIZES)[number]
export const CAPTION_BACKGROUNDS = ['solid', 'translucent', 'none'] as const
export type CaptionBackground = (typeof CAPTION_BACKGROUNDS)[number]
export const APP_LANGUAGES = ['en', 'yo', 'ha', 'ig'] as const
export type AppLanguage = (typeof APP_LANGUAGES)[number]

export const APP_LANGUAGE_NAMES: Record<AppLanguage, string> = {
  en: 'English',
  yo: 'Yorùbá',
  ha: 'Hausa',
  ig: 'Igbo',
}

export interface DeviceSettings {
  /** Start the next episode when the countdown ends. */
  autoplayNext: boolean
  /** Play trailer previews muted on title pages (never in Data Saver or reduced motion). */
  autoplayPreviews: boolean
  /** Subtitle language turned on when a title has it; null = off. */
  subtitleLanguage: string | null
  captionSize: CaptionSize
  captionBackground: CaptionBackground
  appLanguage: AppLanguage
}

interface SettingsState extends DeviceSettings {
  set: (patch: Partial<DeviceSettings>) => void
}

export const DEFAULT_SETTINGS: DeviceSettings = {
  autoplayNext: true,
  autoplayPreviews: true,
  subtitleLanguage: null,
  captionSize: 'default',
  captionBackground: 'solid',
  appLanguage: 'en',
}

const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/

/** Validates what was stored (old versions, edited storage) against the current shape. */
export function sanitizeSettings(raw: unknown): DeviceSettings {
  const p = (raw ?? {}) as Partial<Record<keyof DeviceSettings, unknown>>
  const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T =>
    list.includes(v as T) ? (v as T) : fallback
  return {
    autoplayNext: typeof p.autoplayNext === 'boolean' ? p.autoplayNext : true,
    autoplayPreviews: typeof p.autoplayPreviews === 'boolean' ? p.autoplayPreviews : true,
    subtitleLanguage:
      typeof p.subtitleLanguage === 'string' && LANG_RE.test(p.subtitleLanguage)
        ? p.subtitleLanguage
        : null,
    captionSize: oneOf(p.captionSize, CAPTION_SIZES, 'default'),
    captionBackground: oneOf(p.captionBackground, CAPTION_BACKGROUNDS, 'solid'),
    appLanguage: oneOf(p.appLanguage, APP_LANGUAGES, 'en'),
  }
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(sanitizeSettings({ ...get(), ...patch })),
    }),
    {
      name: 'afterglow:settings',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => sanitizeSettings(s),
      merge: (persisted, current) => ({ ...current, ...sanitizeSettings(persisted) }),
    },
  ),
)

let hydrated = false
/** Loads saved settings once per page, after the first render. */
export function rehydrateSettings() {
  if (hydrated || typeof window === 'undefined') return
  hydrated = true
  void useSettings.persist.rehydrate()
}

/** Caption classes for the player's custom caption renderer. */
export function captionClasses(size: CaptionSize, background: CaptionBackground): string {
  const text =
    size === 'larger'
      ? 'text-3xl sm:text-4xl'
      : size === 'large'
        ? 'text-2xl sm:text-3xl'
        : 'text-lg sm:text-2xl'
  const bg =
    background === 'solid'
      ? 'bg-black/90'
      : background === 'translucent'
        ? 'bg-black/55'
        : 'bg-transparent [text-shadow:0_0_4px_#000,0_2px_6px_#000]'
  return `${text} ${bg}`
}
