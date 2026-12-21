'use client'

import { catchError, type ErrorInfo } from 'next/error'

import { ErrorState } from '@/components/ui/States'

function SectionFallback(props: { name: string }, { retry }: ErrorInfo) {
  return (
    <ErrorState
      title={`${props.name} could not load`}
      description="The rest of the page still works. Try this section again."
      onRetry={() => retry()}
      className="py-10"
    />
  )
}

/**
 * Per-section error boundary: one failing row never takes the page down.
 * Usage: <SectionErrorBoundary name="Continue watching">…</SectionErrorBoundary>
 */
export const SectionErrorBoundary = catchError(SectionFallback)
