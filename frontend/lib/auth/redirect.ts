import type { SessionInfo } from '@/lib/api/types'

/**
 * Where to go after signing in: a same-site path only, so a crafted `next` link cannot send
 * anyone to another site (open redirect).
 */
export function safeNext(next: unknown, fallback = '/home'): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//')) return fallback
  if (next.startsWith('/\\') || /[\u0000-\u001f]/.test(next)) return fallback
  try {
    const url = new URL(next, 'http://afterglow.local')
    if (url.origin !== 'http://afterglow.local') return fallback
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}

/** `?next=…` for a link, or nothing when it would only lead Home. */
export const nextQuery = (next: string) =>
  next === '/home' ? '' : `?next=${encodeURIComponent(next)}`

/** The page to show once a session exists: pick a profile, finish onboarding, or carry on. */
export function nextStep(info: SessionInfo, next: string): string {
  if (!info.user) return `/login${nextQuery(next)}`
  if (!info.profile) return `/profiles${nextQuery(next)}`
  if (!info.profile.onboarded) return `/onboarding${nextQuery(next)}`
  return next
}
