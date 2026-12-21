import type { ArtSeed } from './types.ts'

/**
 * Original, fictional titles used to exercise the art generator and the 3D kit.
 * None of these are real films. The full ~40-title seed catalogue arrives with the mock API.
 */
export const SAMPLE_ART: readonly ArtSeed[] = [
  {
    slug: 'okada-kings',
    title: 'Okada Kings',
    kicker: 'Nollywood · Thriller',
    scene: 'city',
    subject: 'rider',
    palette: 'lagos-dusk',
  },
  {
    slug: 'harmattan-letters',
    title: 'Harmattan Letters',
    kicker: 'Nollywood · Drama',
    scene: 'desert',
    subject: 'lone',
    palette: 'harmattan',
  },
  {
    slug: 'rain-on-euljiro',
    title: 'Rain on Euljiro',
    kicker: 'Korean · Romance',
    scene: 'city',
    subject: 'pair',
    palette: 'seoul-rain',
  },
  {
    slug: 'lantern-fox-of-kori',
    title: 'The Lantern Fox of Kōri',
    kicker: 'Anime · Fantasy',
    scene: 'forest',
    subject: 'lone',
    palette: 'jade-forest',
  },
  {
    slug: 'saffron-rhythm',
    title: 'Saffron Rhythm',
    kicker: 'Bollywood · Musical',
    scene: 'hills',
    subject: 'dancer',
    palette: 'saffron',
  },
  {
    slug: 'neon-overtime',
    title: 'Neon Overtime',
    kicker: 'Hollywood · Crime',
    scene: 'neon',
    subject: 'lone',
    palette: 'neon-ember',
  },
  {
    slug: 'the-tide-keepers',
    title: 'The Tide Keepers',
    kicker: 'Documentary',
    scene: 'sea',
    subject: 'crowd',
    palette: 'deep-sea',
  },
  {
    slug: 'fog-over-camden',
    title: 'Fog over Camden',
    kicker: 'British · Mystery',
    scene: 'hills',
    subject: 'pair',
    palette: 'london-fog',
  },
]
