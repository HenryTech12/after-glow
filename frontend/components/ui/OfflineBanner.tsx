'use client'

import { Icon } from '@/components/ui/Icon'
import { useOnlineStatus } from '@/lib/hooks/useOnlineStatus'

/** Announces loss of connectivity without blocking what is already on screen. */
export function OfflineBanner() {
  const online = useOnlineStatus()
  if (online) return null
  return (
    <div
      role="status"
      className="glass text-text fixed inset-x-3 bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom)+12px)] z-(--z-banner) mx-auto flex max-w-md items-center gap-3 rounded-xl border px-4 py-3 text-sm md:bottom-6"
    >
      <Icon name="offline" className="text-gold-text size-5 shrink-0" />
      <span>You’re offline. Showing what’s already loaded; we’ll reconnect automatically.</span>
    </div>
  )
}
