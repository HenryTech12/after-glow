import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HeroStage, type HeroItem } from '@/components/3d/HeroStage'
import { describeArt } from '@/lib/art/meta'
import { SAMPLE_ART } from '@/lib/art/samples'
import { usePreferences } from '@/lib/store/preferences'

import { setIntersecting, setMedia } from './utils/browser'
import { renderWithMotion } from './utils/render'

const items: HeroItem[] = SAMPLE_ART.slice(0, 3).map((seed, i) => ({
  seed,
  treatment: describeArt(seed).treatment,
  synopsis: `Synopsis ${i}`,
  tags: ['2026'],
  watchingNow: 1200 + i,
}))

const handlers = () => ({
  href: (s: { slug: string }) => `/title/${s.slug}`,
  onPlay: vi.fn(),
  onMoreInfo: vi.fn(),
  onToggleList: vi.fn(),
  onWatchTogether: vi.fn(),
})

const heading = () => screen.getByRole('heading', { level: 2 }).textContent
/**
 * Slug of the featured title: the pressed picker thumbnail, whose scene must be mounted
 * (an outgoing scene may still be fading out beside it).
 */
function shown() {
  const pressed = screen
    .getAllByRole('button', { name: /^Show / })
    .find((b) => b.getAttribute('aria-pressed') === 'true')
  const item = items.find((i) => `Show ${i.seed.title}` === pressed?.getAttribute('aria-label'))
  const slugs = screen.getAllByTestId('hero-scene').map((el) => el.getAttribute('data-slug'))
  return item && slugs.includes(item.seed.slug) ? item.seed.slug : undefined
}

beforeEach(() => {
  usePreferences.setState({ dataMode: 'auto', reduceMotion: false, deviceTilt: false })
  // Only the rotation clock is faked; animation frames stay real so framer's loop is not stranded.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => vi.useRealTimers())

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

describe('HeroStage', () => {
  it('rotates to the next title every interval', async () => {
    renderWithMotion(<HeroStage items={items} {...handlers()} interval={10_000} />)
    expect(heading()).toBe(items[0]!.seed.title)
    await advance(9_900)
    expect(shown()).toBe(items[0]!.seed.slug)
    await advance(200)
    expect(shown()).toBe(items[1]!.seed.slug)
    await advance(10_000)
    expect(shown()).toBe(items[2]!.seed.slug)
    await advance(10_000)
    expect(shown()).toBe(items[0]!.seed.slug)
  })

  it('pauses while hovered or focused', async () => {
    renderWithMotion(<HeroStage items={items} {...handlers()} interval={10_000} />)
    const section = screen.getByRole('region', { name: 'Featured titles' })
    fireEvent.pointerEnter(section, { pointerType: 'mouse' })
    await advance(25_000)
    expect(shown()).toBe(items[0]!.seed.slug)
    fireEvent.pointerLeave(section)
    fireEvent.focus(screen.getByRole('button', { name: 'Play' }))
    await advance(25_000)
    expect(shown()).toBe(items[0]!.seed.slug)
  })

  it('pauses off screen, under reduced motion and with the pause button', async () => {
    setIntersecting(false)
    const a = renderWithMotion(<HeroStage items={items} {...handlers()} interval={10_000} />)
    await advance(25_000)
    expect(shown()).toBe(items[0]!.seed.slug)
    a.unmount()

    setIntersecting(true)
    setMedia('(prefers-reduced-motion: reduce)', true)
    const b = renderWithMotion(<HeroStage items={items} {...handlers()} interval={10_000} />)
    await advance(25_000)
    expect(shown()).toBe(items[0]!.seed.slug)
    expect(screen.queryByRole('button', { name: 'Pause rotation' })).toBeNull()
    b.unmount()

    setMedia('(prefers-reduced-motion: reduce)', false)
    renderWithMotion(<HeroStage items={items} {...handlers()} interval={10_000} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pause rotation' }))
    await advance(25_000)
    expect(shown()).toBe(items[0]!.seed.slug)
    expect(screen.getByRole('button', { name: 'Resume rotation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('switches with the thumbnail picker', async () => {
    renderWithMotion(<HeroStage items={items} {...handlers()} />)
    const pick = screen.getByRole('button', { name: `Show ${items[2]!.seed.title}` })
    fireEvent.click(pick)
    await advance(0)
    expect(pick).toHaveAttribute('aria-pressed', 'true')
    expect(shown()).toBe(items[2]!.seed.slug)
  })

  it('wires Play, More info, My list and Watch together to the featured title', () => {
    const h = handlers()
    renderWithMotion(<HeroStage items={items} {...h} isInList={() => true} />)
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    fireEvent.click(screen.getByRole('button', { name: 'More info' }))
    fireEvent.click(screen.getByRole('button', { name: /My list/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Watch together' }))
    const first = items[0]!.seed
    expect(h.onPlay).toHaveBeenCalledWith(first)
    expect(h.onMoreInfo).toHaveBeenCalledWith(first)
    expect(h.onToggleList).toHaveBeenCalledWith(first)
    expect(h.onWatchTogether).toHaveBeenCalledWith(first)
    expect(screen.getByRole('button', { name: /My list/ })).toHaveAttribute('aria-pressed', 'true')
    // The hidden sizers repeat the copy; only the live slide counts.
    expect(
      screen.getByText('1.2K watching now', { ignore: '[inert] *, script, style' }),
    ).toBeInTheDocument()
  })

  it('draws particles only when motion is allowed, and a single raster in Data Saver', async () => {
    const a = renderWithMotion(<HeroStage items={items} {...handlers()} />)
    // Particles are decorative and wait until the page has settled (useAfterIdle).
    expect(screen.queryByTestId('hero-particles')).toBeNull()
    await advance(250)
    expect(screen.getByTestId('hero-particles')).toBeInTheDocument()
    expect(a.container.querySelector('img[src$="backdrop-near.svg"]')).not.toBeNull()
    a.unmount()
    act(() => usePreferences.getState().setDataMode('saver'))
    const b = renderWithMotion(<HeroStage items={items} {...handlers()} />)
    await advance(250)
    expect(screen.queryByTestId('hero-particles')).toBeNull()
    expect(b.container.querySelector('img[src$="backdrop-near.svg"]')).toBeNull()
    expect(
      screen
        .getByTestId('hero-scene')
        .querySelector('source[type="image/avif"]')
        ?.getAttribute('srcset'),
    ).toBe(`/art/${items[0]!.seed.slug}/backdrop-640.avif 640w`)
  })
})
