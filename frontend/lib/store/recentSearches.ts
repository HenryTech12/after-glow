'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

const MAX = 8

interface RecentSearchesState {
  items: string[]
  add: (query: string) => void
  remove: (query: string) => void
  clear: () => void
}

/** Device-local recent searches, most recent first, case-insensitively de-duplicated. */
export const useRecentSearches = create<RecentSearchesState>()(
  persist(
    (set) => ({
      items: [],
      add: (query) => {
        const q = query.trim().slice(0, 100)
        if (!q) return
        set((s) => ({
          items: [q, ...s.items.filter((i) => i.toLowerCase() !== q.toLowerCase())].slice(0, MAX),
        }))
      },
      remove: (query) => set((s) => ({ items: s.items.filter((i) => i !== query) })),
      clear: () => set({ items: [] }),
    }),
    {
      name: 'afterglow:recent-searches',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      merge: (persisted, current) => {
        const raw = (persisted as { items?: unknown } | undefined)?.items
        const items = Array.isArray(raw)
          ? raw.filter((i): i is string => typeof i === 'string').slice(0, MAX)
          : []
        return { ...current, items }
      },
    },
  ),
)
