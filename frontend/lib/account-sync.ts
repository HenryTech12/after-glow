'use client'

// Keeps this device's watchlist and progress (lib/store/watchlist, lib/store/progress) in step
// with the signed-in profile's library on the API. Loaded lazily, only once a session exists,
// so guests and first paints never download it (D-039).
// - The device stores are a cache of one owner's library: the guest's, or one profile's
//   (OWNER_KEY says whose).
// - First sign-in on a device holding guest data merges it into the profile, losslessly and
//   idempotently (spec 8.2), under an Idempotency-Key kept until the merge succeeds.
// - Later changes are pushed as they happen; failed pushes are retried when back online.
// - What is not yet pushed is also recorded on the device (PENDING_KEY), so leaving the page
//   before a push goes out (or going offline) loses nothing: the next page load sends it
//   instead of overwriting it with the account's older copy.
import { api } from '@/lib/api/client'
import type { Library, Profile, ProgressRecord } from '@/lib/api/types'
import { usePreferences } from '@/lib/store/preferences'
import { useProgress } from '@/lib/store/progress'
import { useWatchlist } from '@/lib/store/watchlist'

export const OWNER_KEY = 'afterglow:library-owner'
const MERGE_KEY = 'afterglow:guest-merge-key'
const PUSH_DELAY_MS = 400
export const PENDING_KEY = 'afterglow:library-pending'

interface Pending {
  owner: string
  watchlist: boolean
  progress: string[]
  removed: string[]
}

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

function savePending() {
  if (!owner) return
  const pending: Pending = {
    owner,
    watchlist: dirtyWatchlist,
    progress: [...dirtyProgress],
    removed: [...removedProgress],
  }
  const empty = !pending.watchlist && !pending.progress.length && !pending.removed.length
  write(PENDING_KEY, empty ? null : JSON.stringify(pending))
}

function readPending(profileId: string): Pending | null {
  try {
    const raw = read(PENDING_KEY)
    const p = raw ? (JSON.parse(raw) as Pending) : null
    if (!p || p.owner !== profileId) return null
    return {
      owner: p.owner,
      watchlist: p.watchlist === true,
      progress: Array.isArray(p.progress) ? p.progress.filter((x) => typeof x === 'string') : [],
      removed: Array.isArray(p.removed) ? p.removed.filter((x) => typeof x === 'string') : [],
    }
  } catch {
    return null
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
      await api.putWatchlist(useWatchlist.getState().items)
      dirtyWatchlist = false
      savePending()
    }
    for (const id of [...removedProgress]) {
      await api.deleteProgress(id)
      removedProgress.delete(id)
      savePending()
    }
    const entries = useProgress.getState().entries
    for (const id of [...dirtyProgress]) {
      const entry = entries.find((e) => e.title_id === id)
      if (entry) {
        await api.putProgress(entry as ProgressRecord)
        pushedAt.set(id, entry.updated_at)
      }
      dirtyProgress.delete(id)
      savePending()
    }
  } catch {
    // Offline or the API failed: everything not yet sent is sent again when back online.
    dirtyWatchlist = true
    for (const e of useProgress.getState().entries) {
      if (pushedAt.get(e.title_id) !== e.updated_at) dirtyProgress.add(e.title_id)
    }
    savePending()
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
    savePending()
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
    savePending()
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
  // This profile's own changes that never reached the API (page left before the push, or
  // offline): the device's copy wins for exactly those, and they are sent now.
  const pending = previous === profile.id ? readPending(profile.id) : null
  if (pending) lib = overlayPending(lib, guest, pending)
  applyLibrary(lib)
  owner = profile.id
  write(OWNER_KEY, profile.id)
  dirtyWatchlist = pending?.watchlist ?? false
  dirtyProgress.clear()
  removedProgress.clear()
  for (const id of pending?.progress ?? []) dirtyProgress.add(id)
  for (const id of pending?.removed ?? []) removedProgress.add(id)
  for (const id of dirtyProgress) pushedAt.delete(id)
  if (!pending) write(PENDING_KEY, null)
  // A profile's data mode applies when it takes over the device, not on every page load, so a
  // change made on this device (player menu) is not undone.
  if (previous !== profile.id) usePreferences.getState().setDataMode(profile.data_mode)
  startPushing()
  if (pending) schedule()
}

/** The account's library with this device's unsent changes laid over it. */
export function overlayPending(lib: Library, device: Library, pending: Pending): Library {
  const removed = new Set(pending.removed)
  const changed = new Map(
    device.progress
      .filter((p) => pending.progress.includes(p.title_id))
      .map((p) => [p.title_id, p]),
  )
  const progress = lib.progress.filter((p) => !removed.has(p.title_id) && !changed.has(p.title_id))
  progress.push(...changed.values())
  progress.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
  return { watchlist: pending.watchlist ? device.watchlist : lib.watchlist, progress }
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
  write(PENDING_KEY, null)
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
