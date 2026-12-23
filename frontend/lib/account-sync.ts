'use client'

// Keeps this device's watchlist and progress (lib/store/watchlist, lib/store/progress) in step
// with the signed-in profile's library on the API. Loaded lazily, only once a session exists,
// so guests and first paints never download it (D-039).
// - The device stores are a cache of one owner's library: the guest's, or one profile's
//   (OWNER_KEY says whose).
// - First sign-in on a device holding guest data merges it into the profile, losslessly and
//   idempotently (spec 8.2), under an Idempotency-Key kept until the merge succeeds.
// - Later changes are pushed as they happen; failed pushes are retried when back online.
import { api } from '@/lib/api/client'
import type { Library, Profile, ProgressRecord } from '@/lib/api/types'
import { usePreferences } from '@/lib/store/preferences'
import { useProgress } from '@/lib/store/progress'
import { useWatchlist } from '@/lib/store/watchlist'

export const OWNER_KEY = 'afterglow:library-owner'
const MERGE_KEY = 'afterglow:guest-merge-key'
const PUSH_DELAY_MS = 400

let owner: string | null = null
let applying = false
let unsubscribe: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let dirtyWatchlist = false
const dirtyProgress = new Set<string>()
const removedProgress = new Set<string>()
let pushedAt = new Map<string, string>()

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the sync still runs for this page.
  }
}

async function hydrateStores() {
  if (!useWatchlist.persist.hasHydrated()) await useWatchlist.persist.rehydrate()
  if (!useProgress.persist.hasHydrated()) await useProgress.persist.rehydrate()
}

function deviceLibrary(): Library {
  return {
    watchlist: useWatchlist.getState().items,
    progress: useProgress.getState().entries as ProgressRecord[],
  }
}

function applyLibrary(lib: Library) {
  applying = true
  useWatchlist.setState({ items: lib.watchlist })
  useProgress.setState({ entries: lib.progress })
  applying = false
  pushedAt = new Map(lib.progress.map((p) => [p.title_id, p.updated_at]))
}

async function push() {
  timer = undefined
  if (!owner) return
  try {
    if (dirtyWatchlist) {
      dirtyWatchlist = false
      await api.putWatchlist(useWatchlist.getState().items)
    }
    for (const id of [...removedProgress]) {
      removedProgress.delete(id)
      await api.deleteProgress(id)
    }
    const entries = useProgress.getState().entries
    for (const id of [...dirtyProgress]) {
      dirtyProgress.delete(id)
      const entry = entries.find((e) => e.title_id === id)
      if (entry) {
        await api.putProgress(entry as ProgressRecord)
        pushedAt.set(id, entry.updated_at)
      }
    }
  } catch {
    // Offline or the API failed: everything not yet sent is sent again when back online.
    dirtyWatchlist = true
    for (const e of useProgress.getState().entries) {
      if (pushedAt.get(e.title_id) !== e.updated_at) dirtyProgress.add(e.title_id)
    }
  }
}

function schedule() {
  if (timer === undefined) timer = setTimeout(() => void push(), PUSH_DELAY_MS)
}

function onOnline() {
  if (dirtyWatchlist || dirtyProgress.size || removedProgress.size) schedule()
}

function startPushing() {
  unsubscribe?.()
  const offWatch = useWatchlist.subscribe((s, prev) => {
    if (applying || s.items === prev.items) return
    dirtyWatchlist = true
    schedule()
  })
  const offProgress = useProgress.subscribe((s, prev) => {
    if (applying || s.entries === prev.entries) return
    const now = new Set(s.entries.map((e) => e.title_id))
    for (const e of prev.entries) {
      if (!now.has(e.title_id)) {
        removedProgress.add(e.title_id)
        pushedAt.delete(e.title_id)
      }
    }
    for (const e of s.entries)
      if (pushedAt.get(e.title_id) !== e.updated_at) dirtyProgress.add(e.title_id)
    schedule()
  })
  window.addEventListener('online', onOnline)
  unsubscribe = () => {
    offWatch()
    offProgress()
    window.removeEventListener('online', onOnline)
  }
}

function newKey() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16)).join('')
}

/**
 * Makes the device stores this profile's library: merges guest data on a device's first
 * sign-in, replaces another profile's cache, or refreshes this profile's own.
 */
export async function syncForProfile(profile: Profile): Promise<void> {
  await hydrateStores()
  // A pending push for the previous owner goes out before the cache changes hands.
  if (timer !== undefined && owner && owner !== profile.id) {
    clearTimeout(timer)
    await push()
  }
  unsubscribe?.()
  unsubscribe = null
  owner = null
  const previous = read(OWNER_KEY)
  let lib: Library
  const guest = deviceLibrary()
  if (previous === null && (guest.watchlist.length > 0 || guest.progress.length > 0)) {
    const key = read(MERGE_KEY) ?? newKey()
    write(MERGE_KEY, key)
    lib = await api.mergeGuest(guest, key)
    write(MERGE_KEY, null)
  } else {
    lib = await api.library()
  }
  applyLibrary(lib)
  owner = profile.id
  write(OWNER_KEY, profile.id)
  // A profile's data mode applies when it takes over the device, not on every page load, so a
  // change made on this device (player menu) is not undone.
  if (previous !== profile.id) usePreferences.getState().setDataMode(profile.data_mode)
  startPushing()
}

/** Signed out: the device goes back to an empty guest library (the account keeps its own). */
export function clearDeviceLibrary() {
  unsubscribe?.()
  unsubscribe = null
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
  owner = null
  dirtyWatchlist = false
  dirtyProgress.clear()
  removedProgress.clear()
  applyLibrary({ watchlist: [], progress: [] })
  write(OWNER_KEY, null)
}

/**
 * On a page load with a signed-in hint: confirm the session, then resume syncing (or, if the
 * session ended elsewhere, drop the cached library).
 */
export async function resumeSync(): Promise<void> {
  const { refreshSession } = await import('@/lib/session')
  const info = await refreshSession()
  if (info.user && info.profile) await syncForProfile(info.profile)
  else if (!info.user && read(OWNER_KEY) !== null) clearDeviceLibrary()
}
