'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

// Device-local watchlist (spec 8.2: guests keep a watchlist on the device). When accounts land
// (Increment 4) it merges losslessly into the server list and the server becomes the source.

export interface WatchlistEntry {
  id: string
  added_at: string
}

interface WatchlistState {
  items: WatchlistEntry[]
  has: (id: string) => boolean
  toggle: (id: string) => boolean
  remove: (id: string) => void
  clear: () => void
}

const MAX_ITEMS = 500

// The viewer's own edits (toggle, remove) since the account sync last took them: id → the
// entry added, or null for removed. Recorded from the first tap on a page, so a tap made before
// the signed-in sync has loaded the account's list is replayed over it instead of being
// replaced by it (lib/account-sync). In memory only, and outside the state (no re-render).
const edits = new Map<string, WatchlistEntry | null>()

/** Hands over (and forgets) the edits recorded since the last call. */
export function takeWatchlistEdits(): Map<string, WatchlistEntry | null> {
  const taken = new Map(edits)
  edits.clear()
  return taken
}

export const useWatchlist = create<WatchlistState>()(
  persist(
    (set, get) => ({
      items: [],
      has: (id) => get().items.some((e) => e.id === id),
      toggle: (id) => {
        const present = get().has(id)
        const entry = { id, added_at: new Date().toISOString() }
        edits.set(id, present ? null : entry)
        set((s) => ({
          items: present
            ? s.items.filter((e) => e.id !== id)
            : [entry, ...s.items].slice(0, MAX_ITEMS),
        }))
        return !present
      },
      remove: (id) => {
        edits.set(id, null)
        set((s) => ({ items: s.items.filter((e) => e.id !== id) }))
      },
      clear: () => set({ items: [] }),
    }),
    {
      name: 'afterglow:watchlist',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({ items: s.items }),
      merge: (persisted, current) => {
        const raw = (persisted as { items?: unknown } | undefined)?.items
        const items = Array.isArray(raw)
          ? raw
              .filter(
                (e): e is WatchlistEntry =>
                  typeof e === 'object' &&
                  e !== null &&
                  typeof (e as WatchlistEntry).id === 'string' &&
                  typeof (e as WatchlistEntry).added_at === 'string',
              )
              .slice(0, MAX_ITEMS)
          : []
        return { ...current, items }
      },
    },
  ),
)

export function rehydrateWatchlist() {
  return useWatchlist.persist.rehydrate()
}
