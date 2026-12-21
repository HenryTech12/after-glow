import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { SectionErrorBoundary } from '@/components/ui/SectionErrorBoundary'

function Broken(): never {
  throw new Error('row exploded')
}

describe('SectionErrorBoundary', () => {
  it('contains a failing section and keeps its siblings rendered', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <main>
        <SectionErrorBoundary name="Continue watching">
          <Broken />
        </SectionErrorBoundary>
        <p>Top 10 still here</p>
      </main>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Continue watching could not load')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.getByText('Top 10 still here')).toBeInTheDocument()
    expect(screen.queryByText('row exploded')).not.toBeInTheDocument()
  })
})
