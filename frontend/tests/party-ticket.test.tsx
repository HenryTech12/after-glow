import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Orb } from '@/components/3d/Orb'
import { PartyTicket, whatsappShareUrl } from '@/components/3d/PartyTicket'
import { requestOrientationPermission } from '@/lib/hooks/useTilt'
import { SAMPLE_ART } from '@/lib/art/samples'

import { setIntersecting } from './utils/browser'
import { renderWithMotion } from './utils/render'

const seed = SAMPLE_ART[0]!

function renderTicket(onRegenerate = vi.fn()) {
  renderWithMotion(
    <PartyTicket
      seed={seed}
      code="GLOW-K7QM-4XT9"
      startsAt="Tonight, 8:30 PM"
      joinUrl="https://example.test/parties?code=GLOW-K7QM-4XT9"
      onRegenerate={onRegenerate}
      back={<button type="button">Lock party</button>}
    />,
  )
  return onRegenerate
}

const nextFrame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(null))))

describe('PartyTicket', () => {
  it('builds a WhatsApp link with the code and join link', () => {
    const url = whatsappShareUrl('Okada Kings', 'GLOW-K7QM-4XT9', 'https://example.test/j?c=1')
    expect(url.startsWith('https://wa.me/?text=')).toBe(true)
    const text = decodeURIComponent(url.slice('https://wa.me/?text='.length))
    expect(text).toContain('Okada Kings')
    expect(text).toContain('Code: GLOW-K7QM-4XT9')
    expect(text).toContain('https://example.test/j?c=1')
  })

  it('shows the code, copies it and regenerates', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const onRegenerate = renderTicket()
    expect(screen.getByTestId('party-code')).toHaveTextContent('GLOW-K7QM-4XT9')
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('GLOW-K7QM-4XT9')
    expect(screen.getByRole('status')).toHaveTextContent('Code copied')
    await user.click(screen.getByRole('button', { name: 'Regenerate' }))
    expect(onRegenerate).toHaveBeenCalledOnce()
    expect(screen.getByRole('link', { name: 'Share to WhatsApp' })).toHaveAttribute(
      'href',
      expect.stringContaining('https://wa.me/?text='),
    )
  })

  it('reports a failed copy', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    renderTicket()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.getByRole('status')).toHaveTextContent('Copy failed')
  })

  it('flips to the controls, keeps the hidden face inert and moves focus', async () => {
    renderTicket()
    const front = screen.getByRole('region', { name: 'Party ticket' })
    expect(front).not.toHaveAttribute('inert')
    expect(screen.queryByRole('button', { name: 'Lock party' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Controls' }))
    await nextFrame()
    expect(front).toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Back to code' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Lock party' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to code' }))
    await nextFrame()
    expect(screen.getByRole('button', { name: 'Controls' })).toHaveFocus()
  })
})

describe('Orb', () => {
  it('draws waveforms and runs only while on screen', () => {
    const a = renderWithMotion(<Orb size={100} state="listening" waveforms />)
    const orb = screen.getByTestId('orb')
    expect(orb).toHaveAttribute('data-state', 'listening')
    expect(orb).toHaveAttribute('data-running', 'true')
    expect(orb).toHaveAttribute('aria-hidden', 'true')
    expect(orb.querySelectorAll('.orb-wave')).toHaveLength(24)
    a.unmount()
    setIntersecting(false)
    renderWithMotion(<Orb size={100} />)
    expect(screen.getByTestId('orb')).toHaveAttribute('data-running', 'false')
    expect(screen.getByTestId('orb').querySelectorAll('.orb-wave')).toHaveLength(0)
  })
})

describe('requestOrientationPermission', () => {
  it('is granted where no permission prompt exists, and follows the prompt on iOS', async () => {
    const original = (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent
    try {
      ;(globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = class {}
      expect(await requestOrientationPermission()).toBe(true)
      ;(globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = {
        requestPermission: () => Promise.resolve('denied'),
      }
      expect(await requestOrientationPermission()).toBe(false)
      ;(globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = {
        requestPermission: () => Promise.resolve('granted'),
      }
      expect(await requestOrientationPermission()).toBe(true)
    } finally {
      ;(globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = original
    }
  })
})
