import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { HeroStage, type HeroItem } from '@/components/3d/HeroStage'
import { HeroStatic } from '@/components/3d/HeroStatic'
import { MotionRoot } from '@/components/motion/MotionRoot'
import { describeArt } from '@/lib/art/meta'
import { SAMPLE_ART } from '@/lib/art/samples'

// The static first-paint hero is swapped for the interactive one after `load` (D-035). The swap
// is only invisible if both render the same markup, so this compares their server HTML exactly.

const items: HeroItem[] = SAMPLE_ART.slice(0, 3).map((seed, i) => ({
  seed,
  treatment: describeArt(seed).treatment,
  synopsis: `Synopsis ${i}`,
  tags: ['2026', 'Drama'],
  badge: i === 0 ? '#1 in Nigeria today' : undefined,
  watchingNow: 1200 + i,
}))

const props = {
  items,
  href: (s: { slug: string }) => `/title/${s.slug}`,
  onPlay: vi.fn(),
  onMoreInfo: vi.fn(),
  onToggleList: vi.fn(),
  onWatchTogether: vi.fn(),
  isInList: (s: { slug: string }) => s.slug === items[1]!.seed.slug,
}

function interactive(index = 0, paused = false) {
  return renderToString(
    <MotionRoot>
      <HeroStage {...props} reactions={['🔥']} initialIndex={index} initialPaused={paused} />
    </MotionRoot>,
  )
}

describe('HeroStatic', () => {
  it('renders exactly the server HTML of HeroStage at rest', () => {
    expect(renderToString(<HeroStatic {...props} />)).toBe(interactive())
  })

  it('matches for a picked slide and a paused rotation', () => {
    expect(renderToString(<HeroStatic {...props} index={1} userPaused />)).toBe(
      interactive(1, true),
    )
  })

  it('loads no animation library', async () => {
    const source = await import('node:fs').then((fs) =>
      [
        'components/3d/HeroStatic.tsx',
        'components/3d/hero-parts.tsx',
        'components/3d/poster-parts.tsx',
      ]
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join('\n'),
    )
    expect(source).not.toMatch(/from 'framer-motion'/)
    expect(source).not.toMatch(/@\/components\/3d\/(Poster3D|HeroStage)'/)
  })
})
