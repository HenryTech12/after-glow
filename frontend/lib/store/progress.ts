'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import type { EpisodeRef, TitleKind } from '@/lib/api/types'
import { PROGRESS_KEY } from '@/lib/home-personal'

// Device-local watch progress (spec 8.2: guests keep their resume position on the device). With
// accounts (Increment 4) it merges into the server's watch_progress and the server becomes the
// source; the rules below (finished, resume point, Continue watching) move server-side with it.

export interface EpisodeProgress {
  position_sec: number
  duration_sec: number
  finished: boolean
}

export interface ProgressEntry {
  title_id: string
  slug: string
  kind: TitleKind
  /** The episode watched most recently (series only). */
  episode: EpisodeRef | null
  /** The episode after it, so a finished episode hands over to the next one. */
  next_episode: EpisodeRef | null
  position_sec: number
  duration_sec: number
  finished: boolean
  updated_at: string
  /** Per-episode positions, keyed by episode id (series only). */
  episodes: Record<string, EpisodeProgress>
}

export interface ProgressUpdate {
  title_id: string
  slug: string
  kind: TitleKind
  episode: EpisodeRef | null
  next_episode: EpisodeRef | null
  position_sec: number
  duration_sec: number
  /** Where the credits start, if known: reaching it counts as finished. */
  credits_start: number | null
}

/** Below this, a position is not worth resuming. */
export const MIN_RESUME_SEC = 10
const MAX_TITLES = 100
const MAX_EPISODES_PER_TITLE = 200

export function isFinished(position: number, duration: number, creditsStart: number | null) {
  if (duration <= 0) return false
  return position >= (creditsStart ?? duration * 0.95)
}

/** Where to start: the saved position, or the beginning if it was finished or barely begun. */
export function resumeFrom(p: Pick<EpisodeProgress, 'position_sec' | 'finished'> | undefined) {
  if (!p || p.finished || p.position_sec < MIN_RESUME_SEC) return 0
  return p.position_sec
}

export interface ContinueItem {
  title_id: string
  slug: string
  episode: EpisodeRef | null
  /** 0–1 */
  progress: number
  remaining_sec: number
  updated_at: string
}

/**
 * Continue watching: unfinished titles, and series whose last episode finished with another one
 * after it (offered from the start), most recent first.
 */
export function continueWatching(entries: readonly ProgressEntry[]): ContinueItem[] {
  return [...entries]
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .flatMap((e): ContinueItem[] => {
      if (!e.finished) {
        if (e.position_sec < MIN_RESUME_SEC) return []
        return [
          {
            title_id: e.title_id,
            slug: e.slug,
            episode: e.episode,
            progress: e.duration_sec > 0 ? e.position_sec / e.duration_sec : 0,
            remaining_sec: Math.max(0, e.duration_sec - e.position_sec),
            updated_at: e.updated_at,
          },
        ]
      }
      if (!e.next_episode) return []
      const next = e.episodes[e.next_episode.id]
      return [
        {
          title_id: e.title_id,
          slug: e.slug,
          episode: e.next_episode,
          progress: next && next.duration_sec > 0 ? next.position_sec / next.duration_sec : 0,
          remaining_sec: next ? Math.max(0, next.duration_sec - next.position_sec) : 0,
          updated_at: e.updated_at,
        },
      ]
    })
}

/** "S1:E3" */
export const episodeLabel = (e: Pick<EpisodeRef, 'season' | 'number'>) =>
  `S${e.season}:E${e.number}`

interface ProgressState {
  entries: ProgressEntry[]
  record: (update: ProgressUpdate) => void
  remove: (titleId: string) => void
  clear: () => void
}

function applyUpdate(entries: ProgressEntry[], u: ProgressUpdate, now: string): ProgressEntry[] {
  const existing = entries.find((e) => e.title_id === u.title_id)
  const finished = isFinished(u.position_sec, u.duration_sec, u.credits_start)
  const episodes = { ...(existing?.episodes ?? {}) }
  if (u.episode) {
    episodes[u.episode.id] = {
      position_sec: u.position_sec,
      duration_sec: u.duration_sec,
      finished,
    }
    const ids = Object.keys(episodes)
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_EPISODES_PER_TITLE))) {
      delete episodes[id]
    }
  }
  const entry: ProgressEntry = {
    title_id: u.title_id,
    slug: u.slug,
    kind: u.kind,
    episode: u.episode,
    next_episode: u.next_episode,
    position_sec: u.position_sec,
    duration_sec: u.duration_sec,
    finished,
    updated_at: now,
    episodes,
  }
  return [entry, ...entries.filter((e) => e.title_id !== u.title_id)].slice(0, MAX_TITLES)
}

const isEntry = (e: unknown): e is ProgressEntry =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as ProgressEntry).title_id === 'string' &&
  typeof (e as ProgressEntry).slug === 'string' &&
  typeof (e as ProgressEntry).position_sec === 'number' &&
  typeof (e as ProgressEntry).duration_sec === 'number' &&
  typeof (e as ProgressEntry).updated_at === 'string' &&
  typeof (e as ProgressEntry).episodes === 'object'

export const useProgress = create<ProgressState>()(
  persist(
    (set) => ({
      entries: [],
      record: (update) =>
        set((s) => ({ entries: applyUpdate(s.entries, update, new Date().toISOString()) })),
      remove: (titleId) =>
        set((s) => ({ entries: s.entries.filter((e) => e.title_id !== titleId) })),
      clear: () => set({ entries: [] }),
    }),
    {
      name: PROGRESS_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({ entries: s.entries }),
      merge: (persisted, current) => {
        const raw = (persisted as { entries?: unknown } | undefined)?.entries
        const entries = Array.isArray(raw) ? raw.filter(isEntry).slice(0, MAX_TITLES) : []
        return { ...current, entries }
      },
    },
  ),
)

let hydrated = false
/** Loads saved progress once per page, after the first render. */
export function rehydrateProgress() {
  if (hydrated || typeof window === 'undefined') return
  hydrated = true
  void useProgress.persist.rehydrate()
}

/** Progress for a title, or one of its episodes. */
export function progressFor(
  entries: readonly ProgressEntry[],
  titleId: string,
  episodeId?: string | null,
): EpisodeProgress | undefined {
  const entry = entries.find((e) => e.title_id === titleId)
  if (!entry) return undefined
  if (episodeId) return entry.episodes[episodeId]
  return {
    position_sec: entry.position_sec,
    duration_sec: entry.duration_sec,
    finished: entry.finished,
  }
}
