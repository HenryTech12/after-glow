'use client'

import { Icon } from '@/components/ui/Icon'

export function RetryConnection() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center gap-2 rounded-full px-6 font-semibold"
    >
      <Icon name="retry" className="size-5" />
      Try again
    </button>
  )
}
