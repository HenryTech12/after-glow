'use client'

import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import type { StudioRole } from '@/lib/api/types'

// Small shared pieces for Studio pages.

export const input =
  'bg-surface-2 border-border min-h-11 w-full rounded-xl border px-3 text-base font-normal focus-visible:border-accent'
export const btn =
  'border-border inline-flex min-h-11 items-center justify-center gap-2 rounded-full border px-4 text-sm font-medium hover:bg-white/10 disabled:opacity-50'
export const primary =
  'bg-accent hover:bg-accent-hover inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold disabled:opacity-50'

export const errorText = (err: unknown, fallback = 'Something went wrong. Try again.') =>
  err instanceof ApiError ? err.message : err instanceof Error ? err.message : fallback

export const RolesContext = createContext<StudioRole[]>([])
export const useRoles = () => useContext(RolesContext)
/** Admins can do everything; otherwise one of the named roles is needed. */
export const can = (roles: readonly StudioRole[], ...need: StudioRole[]) =>
  roles.includes('admin') || need.some((r) => roles.includes(r))
export const isStaff = (roles: readonly StudioRole[]) => roles.some((r) => r !== 'creator')

/** Loads data in an effect; `reload` fetches again and `set` replaces it after a save. */
export function useLoad<T>(fn: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({
    data: null,
    error: null,
  })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    fn().then(
      (data) => live && setState({ data, error: null }),
      (err: unknown) =>
        live && setState((s) => ({ ...s, error: errorText(err, 'Could not load this.') })),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return {
    ...state,
    reload: () => setTick((t) => t + 1),
    set: (data: T) => setState({ data, error: null }),
  }
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: string
  actions?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-2xl font-extrabold md:text-3xl">{title}</h1>
        {description && <p className="text-text-2 mt-1 max-w-2xl text-sm">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className="bg-surface h-48 animate-pulse rounded-3xl"
    />
  )
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="bg-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4"
    >
      <p>{message}</p>
      <button type="button" onClick={onRetry} className={primary}>
        Retry
      </button>
    </div>
  )
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return (
    <p
      role={kind === 'error' ? 'alert' : 'status'}
      className={kind === 'error' ? 'text-accent-text text-sm' : 'text-gold-text text-sm'}
    >
      {children}
    </p>
  )
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
      {hint && <span className="text-text-2 text-xs font-normal">{hint}</span>}
    </label>
  )
}

export const STATUS_LABEL = {
  draft: 'Draft',
  in_review: 'In review',
  scheduled: 'Scheduled',
  published: 'Published',
} as const

export function StatusBadge({ status }: { status: keyof typeof STATUS_LABEL }) {
  const tone =
    status === 'published'
      ? 'bg-accent/20 text-accent-text'
      : status === 'scheduled' || status === 'in_review'
        ? 'bg-gold/15 text-gold-text'
        : 'bg-white/10 text-text-2'
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {STATUS_LABEL[status]}
    </span>
  )
}

/** mm:ss ↔ seconds, for markers. */
export const toClock = (sec: number | null | undefined) =>
  sec === null || sec === undefined
    ? ''
    : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
export function fromClock(v: string): number | null {
  const t = v.trim()
  if (!t) return null
  const m = /^(\d+):([0-5]?\d)$/.exec(t)
  if (m) return Number(m[1]) * 60 + Number(m[2])
  return /^\d+$/.test(t) ? Number(t) : NaN
}
