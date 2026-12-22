import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { OfflineBanner } from '@/components/ui/OfflineBanner'
import { EmptyState, ErrorState } from '@/components/ui/States'

describe('ErrorState', () => {
  it('announces itself and calls onRetry', async () => {
    const onRetry = vi.fn()
    render(<ErrorState title="Row failed" onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Row failed')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('omits the retry button when there is nothing to retry', () => {
    render(<ErrorState title="Gone" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('EmptyState', () => {
  it('renders title, description and action', () => {
    render(
      <EmptyState
        title="Nothing here"
        description="Add something"
        action={<a href="https://example.test/x">Go</a>}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Nothing here' })).toBeInTheDocument()
    expect(screen.getByText('Add something')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go' })).toBeInTheDocument()
  })
})

describe('OfflineBanner', () => {
  it('appears when the connection drops and hides when it returns', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    render(<OfflineBanner />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    act(() => {
      onLine.mockReturnValue(false)
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByRole('status')).toHaveTextContent('You’re offline')

    act(() => {
      onLine.mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
