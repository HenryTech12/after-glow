import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Top10Coverflow, coverflowKey, coverflowPose } from '@/components/3d/Top10Coverflow'
import { SAMPLE_ART } from '@/lib/art/samples'

import { renderWithMotion } from './utils/render'

const items = SAMPLE_ART.slice(0, 5).map((seed, i) => ({ seed, rank: i + 1 }))
const href = (s: { slug: string }) => `/title/${s.slug}`

function centred() {
  return screen
    .getAllByTestId('coverflow-item')
    .findIndex((el) => el.getAttribute('data-centred') === 'true')
}

describe('coverflow maths', () => {
  it('maps keys to the next index and clamps at the ends', () => {
    expect(coverflowKey('ArrowRight', 0, 5)).toBe(1)
    expect(coverflowKey('ArrowRight', 4, 5)).toBe(4)
    expect(coverflowKey('ArrowLeft', 0, 5)).toBe(0)
    expect(coverflowKey('Home', 3, 5)).toBe(0)
    expect(coverflowKey('End', 1, 5)).toBe(4)
    expect(coverflowKey('a', 1, 5)).toBeNull()
  })

  it('rotates neighbours towards the centre, pushes them back and dims them', () => {
    const centre = coverflowPose(0, false)
    expect(centre).toMatchObject({ x: '0%', rotateY: 0, z: 0, dim: 0, opacity: 1 })
    const right = coverflowPose(1, false)
    const left = coverflowPose(-1, false)
    expect(right.rotateY).toBeLessThan(0)
    expect(left.rotateY).toBeGreaterThan(0)
    expect(right.z).toBeLessThan(0)
    expect(right.dim).toBeGreaterThan(0)
    expect(coverflowPose(4, false).opacity).toBe(0)
    expect(right.zIndex).toBeGreaterThan(coverflowPose(2, false).zIndex)
  })

  it('lays out flat under reduced motion', () => {
    expect(coverflowPose(2, true)).toMatchObject({ rotateY: 0, z: 0 })
  })
})

describe('Top10Coverflow', () => {
  it('moves with arrow keys and announces the current title', async () => {
    renderWithMotion(<Top10Coverflow title="Top 10 in Nigeria today" items={items} href={href} />)
    const stage = screen.getByRole('group', { name: /Top 10 in Nigeria today/ })
    expect(centred()).toBe(0)
    stage.focus()
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')
    expect(centred()).toBe(2)
    expect(screen.getByText(`3 of 5: number 3, ${items[2]!.seed.title}`)).toBeInTheDocument()
    await userEvent.keyboard('{End}')
    expect(centred()).toBe(4)
  })

  it('has previous and next buttons that disable at the ends', async () => {
    renderWithMotion(<Top10Coverflow title="Top" items={items} href={href} />)
    const prev = screen.getByRole('button', { name: 'Previous title' })
    const next = screen.getByRole('button', { name: 'Next title' })
    expect(prev).toBeDisabled()
    await userEvent.click(next)
    expect(centred()).toBe(1)
    expect(prev).toBeEnabled()
  })

  it('swipes, and a swipe does not open the title', () => {
    const onOpen = vi.fn()
    renderWithMotion(<Top10Coverflow title="Top" items={items} href={href} onOpen={onOpen} />)
    const stage = screen.getByRole('group', { name: /Top/ })
    fireEvent.pointerDown(stage, { clientX: 300 })
    fireEvent.pointerMove(stage, { clientX: 200 })
    fireEvent.pointerUp(stage, { clientX: 200 })
    fireEvent.click(screen.getByRole('link', { name: `Number 2: ${items[1]!.seed.title}` }))
    expect(centred()).toBe(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('only exposes the centred title to keyboard and screen readers', () => {
    renderWithMotion(<Top10Coverflow title="Top" items={items} href={href} />)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    const [, second] = screen.getAllByTestId('coverflow-item')
    expect(second!.querySelector('[inert]')).not.toBeNull()
  })

  it('opens the centred title, and a click on a side title centres it', async () => {
    const onOpen = vi.fn()
    renderWithMotion(<Top10Coverflow title="Top" items={items} href={href} onOpen={onOpen} />)
    fireEvent.click(screen.getAllByTestId('coverflow-item')[2]!)
    expect(centred()).toBe(2)
    await userEvent.click(screen.getByRole('link', { name: `Number 3: ${items[2]!.seed.title}` }))
    expect(onOpen).toHaveBeenCalledWith(items[2]!.seed)
  })
})
