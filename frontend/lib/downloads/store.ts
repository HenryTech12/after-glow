'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import type { DownloadLicence } from '@/lib/api/types'

// Device-local state for offline downloads (spec 8.13). The files themselves live in Cache
// Storage (lib/downloads/manager.ts); this records what is downloaded, how far it got and the
// licence that lets it play.

export type DownloadState =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'waiting_network'
  | 'waiting_wifi'
  | 'scheduled'
  | 'done'
  | 'error'

export interface DownloadItem {
  licence: DownloadLicence
  /** Which account downloaded it: other accounts on the device never see or play it. */
  user_id: string
  state: DownloadState
  files_done: number
  files_total: number
  bytes_done: number
  error: string | null
  /** The stored files, so they can be deleted again. */
  files: string[]
  updated_at: string
}

export interface DownloadPrefs {
  /** Downloads wait for Wi-Fi (the default, spec 8.13). */
  wifi_only: boolean
  /** Downloads run only inside the night window (local hours). */
  night: boolean
  night_start: number
  night_end: number
  /** Smart downloads: fetch the next episode when one is finished… */
  smart_next: boolean
  /** …and delete what has been watched. */
  smart_remove_watched: boolean
}

export const DEFAULT_DOWNLOAD_PREFS: DownloadPrefs = {
  wifi_only: true,
  night: false,
  night_start: 1,
  night_end: 6,
  smart_next: true,
  smart_remove_watched: false,
}

interface Store {
  items: DownloadItem[]
  prefs: DownloadPrefs
  upsert: (item: DownloadItem) => void
  patch: (id: string, change: Partial<DownloadItem>) => void
  remove: (id: string) => void
  setPrefs: (change: Partial<DownloadPrefs>) => void
}

export const useDownloads = create<Store>()(
  persist(
    (set) => ({
      items: [],
      prefs: DEFAULT_DOWNLOAD_PREFS,
      upsert: (item) =>
        set((s) => ({
          items: [...s.items.filter((x) => x.licence.id !== item.licence.id), item],
        })),
      patch: (id, change) =>
        set((s) => ({
          items: s.items.map((x) =>
            x.licence.id === id ? { ...x, ...change, updated_at: new Date().toISOString() } : x,
          ),
        })),
      remove: (id) => set((s) => ({ items: s.items.filter((x) => x.licence.id !== id) })),
      setPrefs: (change) => set((s) => ({ prefs: { ...s.prefs, ...change } })),
    }),
    {
      name: 'afterglow:downloads',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
    },
  ),
)

export const rehydrateDownloads = () => {
  void useDownloads.persist.rehydrate()
}

/** Whether the hour (0–23) is inside a night window that may wrap past midnight. */
export function inWindow(hour: number, start: number, end: number): boolean {
  return start === end
    ? true
    : start < end
      ? hour >= start && hour < end
      : hour >= start || hour < end
}

export function isExpired(item: DownloadItem, now: number): boolean {
  return Date.parse(item.licence.expires_at) <= now
}
