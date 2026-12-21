import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { DetailModal } from '@/components/3d/DetailModal'
import type { ArtSeed } from '@/lib/art'
import { SAMPLE_ART } from '@/lib/art/samples'

import { renderWithMotion } from './utils/render'

const seed = SAMPLE_ART[1]!

function Harness() {
  const [open, setOpen] = useState<ArtSeed | null>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(seed)}>
        Open details
      </button>
      <DetailModal seed={open} layoutId="card-x" onClose={() => setOpen(null)}>
        <button type="button">Play</button>
      </DetailModal>
    </>
  )
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 400)))

describe('DetailModal', () => {
  it('opens a labelled dialog, focuses Close and locks page scroll', async () => {
    renderWithMotion(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open details' }))
    const dialog = screen.getByRole('dialog', { name: seed.title })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await act(() => new Promise((r) => setTimeout(r, 10)))
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('closes on Escape and returns focus to the opener', async () => {
    renderWithMotion(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open details' })
    await userEvent.click(opener)
    await userEvent.keyboard('{Escape}')
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    expect(document.body.style.overflow).toBe('')
  })

  it('traps Tab inside the dialog', async () => {
    renderWithMotion(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open details' }))
    await act(() => new Promise((r) => setTimeout(r, 10)))
    const close = screen.getByRole('button', { name: 'Close' })
    const play = screen.getByRole('button', { name: 'Play' })
    // jsdom has no layout, so mark both as rendered for the trap's visibility check.
    for (const el of [close, play])
      Object.defineProperty(el, 'offsetParent', { value: document.body })
    play.focus()
    await userEvent.tab()
    expect(close).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(play).toHaveFocus()
  })

  it('closes from the backdrop and the Close button', async () => {
    renderWithMotion(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open details' }))
    await userEvent.click(screen.getByTestId('modal-backdrop'))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Open details' }))
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
