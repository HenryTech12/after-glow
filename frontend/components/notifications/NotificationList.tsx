'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import { EmptyState, ErrorState } from '@/components/ui/States'
import { ApiError } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { AppNotification, NotificationKind } from '@/lib/api/types'

const KIND_LABEL: Record<NotificationKind, string> = {
  party_invite: 'Invite',
  party_request: 'Party request',
  party_reminder: 'Reminder',
  party_live: 'Live',
  party_cancelled: 'Cancelled',
  new_episode: 'New',
  mention: 'Mention',
  reply: 'Reply',
  request_arrived: 'You asked for it',
  producer_approved: 'Studio',
  producer_declined: 'Studio',
}

function ago(iso: string, now: number): string {
  const mins = Math.round((now - Date.parse(iso)) / 60_000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** Notifications with party invite actions. Opening the list marks what it shows as read. */
export function NotificationList({
  compact = false,
  onNavigate,
  onUnread,
}: {
  compact?: boolean
  onNavigate?: () => void
  onUnread?: (n: number) => void
}) {
  const router = useRouter()
  const [items, setItems] = useState<AppNotification[] | 'error' | null>(null)
  const [now, setNow] = useState(0)
  const [tick, setTick] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    const ac = new AbortController()
    socialApi
      .notifications(ac.signal)
      .then((r) => {
        setNow(Date.now())
        setItems(compact ? r.items.slice(0, 6) : r.items)
        const unreadIds = r.items.filter((n) => !n.read).map((n) => n.id)
        if (unreadIds.length) {
          socialApi.markRead(unreadIds).catch(() => undefined)
        }
        onUnread?.(0)
      })
      .catch(() => {
        if (!ac.signal.aborted) setItems('error')
      })
    return () => ac.abort()
  }, [compact, tick, onUnread])

  const reload = useCallback(() => setTick((n) => n + 1), [])

  const answer = async (n: AppNotification, accept: boolean) => {
    if (!n.party_id) return
    try {
      if (accept) {
        const party = await socialApi.accept(n.party_id)
        if (party.status === 'live') {
          onNavigate?.()
          router.push(`/parties/${party.id}`)
          return
        }
      } else {
        await socialApi.decline(n.party_id)
      }
      reload()
    } catch (err) {
      setErrors((e) => ({
        ...e,
        [n.id]: err instanceof ApiError ? err.message : 'That did not work.',
      }))
    }
  }

  if (items === 'error')
    return <ErrorState title="We could not load notifications" onRetry={reload} />
  if (!items) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2 p-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="bg-surface-2 h-16 animate-pulse rounded-2xl" />
        ))}
      </div>
    )
  }
  if (!items.length) {
    return (
      <EmptyState
        title="You’re all caught up"
        description="Party invites, reminders, new episodes and replies show here."
        className={compact ? 'py-8' : ''}
      />
    )
  }
  return (
    <ul className="flex flex-col gap-1">
      {items.map((n) => (
        <li key={n.id} className={`relative rounded-2xl p-3 ${n.read ? '' : 'bg-white/5'}`}>
          <div className="flex gap-3">
            <span
              aria-hidden="true"
              className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : n.kind === 'party_live' ? 'bg-live' : 'bg-accent'}`}
            />
            <div className="min-w-0 flex-1">
              <Link
                href={n.href}
                onClick={onNavigate}
                className="font-semibold after:absolute after:inset-0 after:rounded-2xl hover:underline"
              >
                {n.title}
              </Link>
              <p className="text-text-2 text-sm">{n.body}</p>
              <p className="text-muted mt-0.5 text-xs">
                <span className="sr-only">{n.read ? '' : 'Unread. '}</span>
                {KIND_LABEL[n.kind]} · {ago(n.created_at, now)}
              </p>
              {n.actionable && (
                <div className="relative z-10 mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void answer(n, true)}
                    className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-4 text-sm font-semibold"
                  >
                    {n.kind === 'party_request' ? 'Accept' : 'Accept invite'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void answer(n, false)}
                    className="border-border min-h-11 rounded-full border px-4 text-sm font-semibold"
                  >
                    {n.kind === 'party_request' ? 'Ignore' : 'Decline'}
                  </button>
                </div>
              )}
              {errors[n.id] && (
                <p role="alert" className="text-accent-text relative z-10 mt-1 text-sm">
                  {errors[n.id]}
                </p>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  )
}
