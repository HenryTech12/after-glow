'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'

import { NotificationList } from './NotificationList'

/** The bell's panel (desktop): the latest notifications, with a link to all of them. */
export default function NotificationPanel({
  onClose,
  onUnread,
}: {
  onClose: () => void
  onUnread: (n: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label="Notifications"
      className="bg-surface border-border absolute top-full right-0 mt-2 flex max-h-[70dvh] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-3xl border shadow-2xl outline-none"
    >
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <h2 className="font-display text-lg font-bold">Notifications</h2>
        <Link
          href="/notifications"
          onClick={onClose}
          className="text-text-2 hover:text-text inline-flex min-h-11 items-center text-sm font-semibold"
        >
          See all
        </Link>
      </div>
      <div className="overflow-y-auto px-2 pb-2">
        <NotificationList compact onNavigate={onClose} onUnread={onUnread} />
      </div>
    </div>
  )
}
