'use client'

import { Component, type ErrorInfo, type ReactNode } from 'react'

import { ErrorState } from '@/components/ui/States'

interface Props {
  /** Shown in the fallback: "{name} could not load". */
  name: string
  children: ReactNode
}

interface State {
  error: Error | null
}

/**
 * Per-section error boundary: one failing row never takes the page down. Retry re-mounts the
 * section. A plain class boundary rather than next/error's catchError, which pulls Next's
 * default error page into the first-route bundle (DECISIONS D-007).
 */
export class SectionErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.name}] section failed`, error, info.componentStack)
  }

  private retry = () => this.setState({ error: null })

  override render() {
    if (this.state.error) {
      return (
        <ErrorState
          title={`${this.props.name} could not load`}
          description="The rest of the page still works. Try this section again."
          onRetry={this.retry}
          className="py-10"
        />
      )
    }
    return this.props.children
  }
}
