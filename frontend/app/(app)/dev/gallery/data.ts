import type { HeroItem } from '@/components/3d/HeroStage'
import { SAMPLE_ART } from '@/lib/art/samples'
import type { ArtSeed } from '@/lib/art'
import { describeArt } from '@/lib/art/meta'

/** Original synopses for the fictional sample titles. None of these are real films. */
export const SYNOPSES: Record<string, string> = {
  'okada-kings':
    'Three okada riders in Lagos stumble onto a courier job that every gang in the city wants to stop.',
  'harmattan-letters':
    'Through one dusty dry season, a postmistress in Kano answers letters meant for a man who never came home.',
  'rain-on-euljiro':
    'Two print-shop workers in Seoul keep missing each other by one rainy evening at a time.',
  'lantern-fox-of-kori':
    'A fox spirit who guards a mountain lantern must find a new keeper before the last flame goes out.',
  'saffron-rhythm':
    'A wedding choreographer has nine days to teach two feuding families one dance.',
  'neon-overtime':
    'A night-shift paramedic becomes the only witness to a heist that happened in plain sight.',
  'the-tide-keepers':
    'A year with the fishing communities of the Gulf of Guinea as the coastline moves inland.',
  'fog-over-camden':
    'Two retired detectives reopen the case that ended their friendship thirty years ago.',
}

export function seedBySlug(slug: string): ArtSeed {
  const seed = SAMPLE_ART.find((s) => s.slug === slug)
  if (!seed) throw new Error(`Unknown sample ${slug}`)
  return seed
}

export const HERO_ITEMS: readonly HeroItem[] = [
  {
    seed: seedBySlug('okada-kings'),
    treatment: describeArt(seedBySlug('okada-kings')).treatment,
    synopsis: SYNOPSES['okada-kings'] ?? '',
    tags: ['2026', 'Thriller', '1h 52m', '16+', 'CC'],
    badge: '#1 in Nigeria today',
    watchingNow: 12_400,
  },
  {
    seed: seedBySlug('rain-on-euljiro'),
    treatment: describeArt(seedBySlug('rain-on-euljiro')).treatment,
    synopsis: SYNOPSES['rain-on-euljiro'] ?? '',
    tags: ['2025', 'Romance', '1h 47m', '13+', 'CC'],
    badge: 'New on Afterglow',
    watchingNow: 3_180,
  },
  {
    seed: seedBySlug('lantern-fox-of-kori'),
    treatment: describeArt(seedBySlug('lantern-fox-of-kori')).treatment,
    synopsis: SYNOPSES['lantern-fox-of-kori'] ?? '',
    tags: ['2026', 'Anime', '12 episodes', '10+', 'CC'],
    badge: 'Anime spotlight',
    watchingNow: 8_950,
  },
]

/** A seed whose artwork does not exist, to show the no-broken-images fallback. */
export const MISSING_ART: ArtSeed = {
  slug: 'artwork-not-exported',
  title: 'Artwork Unavailable',
  kicker: 'Fallback demo',
  palette: 'harmattan',
}

export { SAMPLE_ART }
