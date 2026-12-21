import type { ReactNode } from 'react'

import { Icon } from '@/components/ui/Icon'

interface StateProps {
  title: string
  description?: string
  action?: ReactNode
  className?: string
}

/** Empty state: the orb stands in for content that does not exist yet. */
export function EmptyState({ title, description, action, className = '' }: StateProps) {
  return (
    <section
      className={`flex flex-col items-center px-6 py-16 text-center ${className}`}
      aria-label={title}
    >
      <span className="orb-dot mb-8 size-16 opacity-90" aria-hidden="true" />
      <h2 className="text-2xl font-semibold text-balance">{title}</h2>
      {description && <p className="text-text-2 mt-3 max-w-md text-pretty">{description}</p>}
      {action && <div className="mt-8">{action}</div>}
    </section>
  )
}

interface ErrorStateProps extends StateProps {
  onRetry?: () => void
}

/** Error state with a Retry action. Never a blank screen. */
export function ErrorState({
  title,
  description,
  onRetry,
  action,
  className = '',
}: ErrorStateProps) {
  return (
    <section
      role="alert"
      className={`flex flex-col items-center px-6 py-16 text-center ${className}`}
    >
      <h2 className="text-2xl font-semibold text-balance">{title}</h2>
      {description && <p className="text-text-2 mt-3 max-w-md text-pretty">{description}</p>}
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center gap-2 rounded-full px-6 font-semibold transition-colors duration-(--dur-fast)"
          >
            <Icon name="retry" className="size-5" />
            Retry
          </button>
        )}
        {action}
      </div>
    </section>
  )
}
