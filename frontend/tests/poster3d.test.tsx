import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ArtImage } from '@/components/art/ArtImage'
import {
  POSTER_VARIANTS,
  Poster3D,
  type Poster3DVariant,
  formatCount,
} from '@/components/3d/Poster3D'
import { rankColor } from '@/components/3d/RankNumeral'
import { SAMPLE_ART } from '@/lib/art/samples'
import { usePreferences } from '@/lib/store/preferences'

import { setMedia } from './utils/browser'
import { renderWithMotion } from './utils/render'

const seed = SAMPLE_ART[0]!

beforeEach(() => {
  usePreferences.setState({ dataMode: 'auto', reduceMotion: false, deviceTilt: false })
  setMedia('(hover: hover) and (pointer: fine)', true)
})

describe('Poster3D', () => {
  it.each(Object.keys(POSTER_VARIANTS) as Poster3DVariant[])(
    'renders the %s variant as one link named after the title',
    (variant) => {
      const { container } = render(
        <Poster3D seed={seed} variant={variant} href="/title/okada-kings" rank={1} />,
      )
      expect(screen.getByRole('link', { name: 'Number 1: Okada Kings' })).toHaveAttribute(
        'href',
        '/title/okada-kings',
      )
      expect(container.querySelector(`[data-variant="${variant}"]`)).not.toBeNull()
    },
  )

  it('layers background and subject artwork for depth', () => {
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]')!
    expect(root).toHaveAttribute('data-layered', 'true')
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))
    expect(srcs).toEqual(['/art/okada-kings/poster-bg.svg', '/art/okada-kings/poster-subject.svg'])
  })

  it('uses a single small raster in Data Saver', () => {
    act(() => usePreferences.getState().setDataMode('saver'))
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    expect(container.querySelector('[data-variant]')).toHaveAttribute('data-layered', 'false')
    const avif = container.querySelector('source[type="image/avif"]')!
    expect(avif.getAttribute('srcset')).toBe('/art/okada-kings/poster-240.avif 240w')
  })

  it('falls back to the raster, then to a gradient, when artwork fails', () => {
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('[data-variant]')).toHaveAttribute('data-layered', 'false')
    fireEvent.error(container.querySelector('picture img')!)
    expect(screen.getByTestId('art-fallback')).toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
  })

  it('tilts towards the pointer and lifts on hover', async () => {
    const { container } = renderWithMotion(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]') as HTMLElement
    root.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 300, right: 200, bottom: 300 }) as DOMRect
    fireEvent.pointerEnter(root, { pointerType: 'mouse' })
    fireEvent.pointerMove(root, { pointerType: 'mouse', clientX: 200, clientY: 0 })
    const plane = screen.getByTestId('poster-plane')
    await waitFor(() => expect(plane.style.transform).toMatch(/rotateY\(\d/), { timeout: 3000 })
    expect(plane.style.transform).toMatch(/rotateX\(\d/)
    await waitFor(() => expect(plane.style.transform).toMatch(/scale\(1\.0[1-6]/))
    fireEvent.pointerLeave(root, { pointerType: 'mouse' })
    await waitFor(() => expect(plane.style.transform).toBe('none'), { timeout: 3000 })
  })

  it('does not tilt or lift under reduced motion', async () => {
    setMedia('(prefers-reduced-motion: reduce)', true)
    const { container } = render(<Poster3D seed={seed} variant="poster2x3" href="/t" />)
    const root = container.querySelector('[data-variant]') as HTMLElement
    fireEvent.pointerEnter(root, { pointerType: 'mouse' })
    fireEvent.pointerMove(root, { pointerType: 'mouse', clientX: 200, clientY: 0 })
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByTestId('poster-plane').style.transform).toBe('none')
  })

  it('opens in place on a plain click and keeps modifier clicks as navigation', async () => {
    const onOpen = vi.fn()
    render(<Poster3D seed={seed} variant="card16x9" href="/t" onOpen={onOpen} />)
    const link = screen.getByRole('link', { name: 'Okada Kings' })
    fireEvent.click(link)
    expect(onOpen).toHaveBeenCalledWith(seed)
    const ctrl = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })
    link.dispatchEvent(ctrl)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('offers Play and My list with the reason as description', async () => {
    const onPlay = vi.fn()
    const onToggle = vi.fn()
    render(
      <Poster3D
        seed={seed}
        variant="card16x9"
        href="/t"
        reason="Because you watched Harmattan Letters"
        onPlay={onPlay}
        onToggleList={onToggle}
        inList
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Play Okada Kings' }))
    expect(onPlay).toHaveBeenCalledWith(seed)
    const list = screen.getByRole('button', { name: 'Remove Okada Kings from My list' })
    expect(list).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(list)
    expect(onToggle).toHaveBeenCalledWith(seed)
    expect(screen.getByRole('link', { name: 'Okada Kings' })).toHaveAccessibleDescription(
      'Because you watched Harmattan Letters',
    )
  })

  it('shows resume progress, live count and the moment reaction meter', () => {
    render(
      <Poster3D
        seed={seed}
        variant="moment"
        href="/t"
        progress={0.425}
        liveCount={842}
        momentAt="1:12:04"
        reactionLevel={0.7}
      />,
    )
    expect(screen.getByRole('progressbar', { name: 'Okada Kings watched' })).toHaveAttribute(
      'aria-valuenow',
      '43',
    )
    expect(screen.getByRole('meter', { name: 'Live reactions' })).toHaveAttribute(
      'aria-valuenow',
      '70',
    )
    expect(screen.getByRole('link')).toHaveTextContent('842 watching now')
  })

  it('draws the rank numeral for the top10 variant', () => {
    const { container } = render(<Poster3D seed={seed} variant="top10" href="/t" rank={2} />)
    expect(container.querySelector('[data-rank="2"]')).not.toBeNull()
  })
})

describe('helpers', () => {
  it('colours rank numerals red, gold, then ivory', () => {
    expect(rankColor(1)).toBe('var(--accent)')
    expect(rankColor(2)).toBe('var(--gold)')
    expect(rankColor(3)).toBe('var(--text)')
  })

  it('formats live counts compactly', () => {
    expect(formatCount(842)).toBe('842')
    expect(formatCount(12_400)).toBe('12.4K')
    expect(formatCount(3_000)).toBe('3K')
    expect(formatCount(1_250_000)).toBe('1.3M')
  })
})

describe('ArtImage', () => {
  it('offers AVIF and WebP at 1x, 2x and 3x with reserved dimensions', () => {
    const { container } = render(<ArtImage seed={seed} aspect="backdrop" sizes="100vw" priority />)
    expect(container.querySelector('source[type="image/avif"]')?.getAttribute('srcset')).toBe(
      '/art/okada-kings/backdrop-640.avif 640w, /art/okada-kings/backdrop-1280.avif 1280w, /art/okada-kings/backdrop-1920.avif 1920w',
    )
    const img = screen.getByRole('img', { name: 'Okada Kings artwork' })
    expect(img).toHaveAttribute('width', '1600')
    expect(img).toHaveAttribute('height', '900')
    expect(img).toHaveAttribute('loading', 'eager')
    expect(img).toHaveAttribute('fetchpriority', 'high')
  })
})
