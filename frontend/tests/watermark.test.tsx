// The session watermark overlay (P4, D-122): hidden from assistive technology, never in the
// way of the pointer, moves only with transform, and holds still under reduced motion.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import Watermark from '@/components/player/Watermark'

import { setMedia } from './utils/browser'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  setMedia('(prefers-reduced-motion: reduce)', false)
})

describe('Watermark', () => {
  it('is decorative and out of the way', () => {
    const { container } = render(<Watermark code="QX7M-RK42" />)
    const mark = screen.getByTestId('watermark')
    expect(mark.textContent).toBe('QX7M-RK42')
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.getAttribute('aria-hidden')).toBe('true')
    expect(wrapper.className).toContain('pointer-events-none')
    expect(mark.style.transform).toMatch(/^translate\(/)
    expect(mark.style.transition).toMatch(/transform/)
  })

  it('drifts every 24 s while the page is visible', () => {
    render(<Watermark code="QX7M-RK42" />)
    const mark = screen.getByTestId('watermark')
    const first = mark.style.transform
    act(() => void vi.advanceTimersByTime(24_000))
    expect(mark.style.transform).not.toBe(first)
  })

  it('holds still under reduced motion, changing place once a minute without sliding', () => {
    setMedia('(prefers-reduced-motion: reduce)', true)
    render(<Watermark code="QX7M-RK42" />)
    const mark = screen.getByTestId('watermark')
    expect(mark.style.transition).toBe('none')
    const first = mark.style.transform
    act(() => void vi.advanceTimersByTime(24_000))
    expect(mark.style.transform).toBe(first)
    act(() => void vi.advanceTimersByTime(36_000))
    expect(mark.style.transform).not.toBe(first)
  })
})
