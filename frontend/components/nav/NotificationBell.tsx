'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'

import { Icon } from '@/components/ui/Icon'
import { isActivePath, UTILITY_NAV } from '@/lib/navigation'

const NotificationPanel = lazy(() => import('@/components/notifications/NotificationPanel'))

const signedIn = () =>
  typeof document !== 'undefined' && document.documentElement.hasAttribute('data-signed')

/**
 * The bell. A plain link to /notifications for guests, phones and without JavaScript; on a
 * desktop with an account it opens the panel instead. The unread count loads after the page
 * is idle, and only for a signed-in viewer.
 */
export function NotificationBell() {
  const pathname = usePathname()
  const active = isActivePath(pathname, UTILITY_NAV.notifications.href)
  const [open, setOpen] = useState(false)
  const [unread, setUnread] = useState(0)

  useEffect(() => {
    if (!signedIn()) return
    let cancelled = false
    const load = () =>
      import('@/lib/api/social')
        .then((m) => m.socialApi.notifications())
        .then((r) => {
          if (!cancelled) setUnread(r.unread)
        })
        .catch(() => undefined)
    const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1500))
    idle(() => void load())
    const id = window.setInterval(() => void load(), 60_000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [pathname])

  const close = useCallback(() => setOpen(false), [])
  const label = unread ? `Notifications, ${unread} unread` : UTILITY_NAV.notifications.label

  return (
    <div className="relative">
      <Link
        href={UTILITY_NAV.notifications.href}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        aria-expanded={open || undefined}
        title={UTILITY_NAV.notifications.label}
        onClick={(e) => {
          if (!signedIn() || !window.matchMedia('(min-width: 768px)').matches) return
          e.preventDefault()
          setOpen((o) => !o)
        }}
        className={`relative inline-flex size-11 items-center justify-center rounded-full transition-colors duration-(--dur-fast) hover:bg-white/8 ${
          active ? 'text-text' : 'text-text-2 hover:text-text'
        }`}
      >
        <Icon name="bell" className="size-[22px]" />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="bg-accent absolute top-1.5 right-1.5 grid min-w-4 place-items-center rounded-full px-1 text-[10px] leading-4 font-bold text-white"
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Link>
      {open && (
        <Suspense fallback={null}>
          <NotificationPanel onClose={close} onUnread={setUnread} />
        </Suspense>
      )}
    </div>
  )
}
