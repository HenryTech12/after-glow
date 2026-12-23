'use client'

import { useEffect, useSyncExternalStore } from 'react'

import { api } from '@/lib/api/client'
import type { Profile, SessionInfo } from '@/lib/api/types'
import { writeSessionHint } from '@/lib/session-hint'

// Who is signed in on this device, as the API reports it (GET /auth/session). Components that
// need it read it through useSession(); every rule it implies is enforced by the API too.

export type SessionStatus = 'loading' | 'ready' | 'error'

interface State {
  status: SessionStatus
  info: SessionInfo
}

const GUEST: SessionInfo = { user: null, profile: null, profiles_count: 0 }
let state: State = { status: 'loading', info: GUEST }
let inflight: Promise<SessionInfo> | null = null
const listeners = new Set<() => void>()
const SERVER_STATE: State = { status: 'loading', info: GUEST }

function set(next: State) {
  state = next
  for (const l of listeners) l()
}

function hintFor(info: SessionInfo) {
  if (!info.user) return null
  const name = info.profile?.name ?? info.user.display_name
  return { i: (name.trim()[0] ?? '?').toUpperCase(), a: info.profile?.avatar ?? 'ember' }
}

/** Records a session the API returned (after sign-in, profile choice, sign-out). */
export function setSession(info: SessionInfo) {
  writeSessionHint(hintFor(info))
  set({ status: 'ready', info })
}

/** Asks the API who is signed in. Concurrent callers share one request. */
export function refreshSession(): Promise<SessionInfo> {
  inflight ??= api
    .session()
    .then((info) => {
      setSession(info)
      return info
    })
    .catch((err: unknown) => {
      set({ status: 'error', info: state.info })
      throw err
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function useSession(): State & { retry: () => void } {
  const snapshot = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
    () => SERVER_STATE,
  )
  useEffect(() => {
    if (state.status === 'loading') refreshSession().catch(() => undefined)
  }, [])
  return { ...snapshot, retry: () => void refreshSession().catch(() => undefined) }
}

/**
 * After the API confirms a session with a profile: bring this device's library in line with it
 * (guest merge on first sign-in), then apply the profile's data mode.
 */
export async function adoptSession(info: SessionInfo): Promise<void> {
  setSession(info)
  if (!info.user || !info.profile) return
  const sync = await import('@/lib/account-sync')
  await sync.syncForProfile(info.profile)
}

export async function signOut(): Promise<void> {
  await api.logout()
  const sync = await import('@/lib/account-sync')
  sync.clearDeviceLibrary()
  setSession(GUEST)
}

export const profileInitial = (p: Pick<Profile, 'name'>) => (p.name.trim()[0] ?? '?').toUpperCase()
