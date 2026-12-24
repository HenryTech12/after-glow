import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { Poster3D } from '@/components/3d/Poster3D'
import { SAMPLE_ART } from '@/lib/art/samples'
import { usePreferences } from '@/lib/store/preferences'

import { setMedia } from './utils/browser'

// When Poster3D fetches its tilt driver (D-054): on hover with a fine pointer, on keyboard
// focus, or for the opt-in phone tilt; never for a tap or a touch.

const driver = {
  point: vi.fn(),
  lift: vi.fn(),
  reset: vi.fn(),
  followDevice: vi.fn(() => () => {}),
  destroy: vi.fn(),
}
const attachTilt = vi.fn(() => driver)
vi.mock('@/components/3d/poster-tilt', () => ({ attachTilt }))

const seed = SAMPLE_ART[0]!
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

beforeEach(() => {
  attachTilt.mockClear()
  driver.point.mockClear()
  driver.lift.mockClear()
  usePreferences.setState({ dataMode: 'auto', reduceMotion: false, deviceTilt: false })
})

describe('Poster3D tilt driver loading', () => {
  it('a touch or a tap never loads it', async () => {
    setMedia('(hover: hover) and (pointer: fine)', false)
    setMedia('(pointer: coarse)', true)
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]') as HTMLElement
    fireEvent.pointerEnter(root, { pointerType: 'touch' })
    fireEvent.pointerMove(root, { pointerType: 'touch', clientX: 10, clientY: 10 })
    // A tap focuses the link, but not visibly: no lift, so nothing to load.
    fireEvent.focus(screen.getByRole('link'))
    await settle()
    expect(attachTilt).not.toHaveBeenCalled()
  })

  it('a mouse hover loads it and applies the pointer position it missed', async () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]') as HTMLElement
    root.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 300, right: 200, bottom: 300 }) as DOMRect
    fireEvent.pointerEnter(root, { pointerType: 'mouse', clientX: 200, clientY: 0 })
    await waitFor(() => expect(attachTilt).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(driver.point).toHaveBeenCalledWith(0.5, -0.5))
    expect(driver.lift).toHaveBeenLastCalledWith(true, true)
  })

  it('phone tilt, once the user turns it on, loads it and follows the sensors', async () => {
    setMedia('(hover: hover) and (pointer: fine)', false)
    setMedia('(pointer: coarse)', true)
    usePreferences.setState({ deviceTilt: true })
    render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    await waitFor(() => expect(attachTilt).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(driver.followDevice).toHaveBeenCalled())
  })

  it('Data Saver keeps the card static', async () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    act(() => usePreferences.getState().setDataMode('saver'))
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    fireEvent.pointerEnter(container.querySelector('[data-variant]')!, { pointerType: 'mouse' })
    await settle()
    expect(attachTilt).not.toHaveBeenCalled()
  })
})

describe('Poster3D under a resting pointer', () => {
  it('a move without pointerenter (card mounted under the pointer) still tilts', async () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]') as HTMLElement
    root.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 300, right: 200, bottom: 300 }) as DOMRect
    fireEvent.pointerMove(root, { pointerType: 'mouse', clientX: 200, clientY: 0 })
    await waitFor(() => expect(attachTilt).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(driver.point).toHaveBeenCalledWith(0.5, -0.5))
  })
})
