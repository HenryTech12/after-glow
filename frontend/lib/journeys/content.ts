import type { JourneySection } from '@/components/marketing/ScrollJourney'

import type { JourneyId } from './frames'

// Copy for the four scroll journeys (spec 9). It describes what the product does, with no
// figures we have not measured.

export const JOURNEYS: Record<JourneyId, { label: string; sections: JourneySection[] }> = {
  'frame-by-frame': {
    label: 'Frame by Frame: a journey along a film strip',
    sections: [
      {
        kicker: 'Frame by Frame',
        heading: 'Every story, from everywhere.',
        body: 'Nollywood premieres beside Korean thrillers, anime, Bollywood musicals, Hollywood nights and the documentaries everyone talks about.',
      },
      {
        heading: 'Lagos at dusk. Seoul in the rain.',
        body: 'One catalogue for the whole world, built to start fast on the phone in your hand.',
      },
      {
        heading: 'Tell Glow how you want to feel.',
        body: 'Three picks for tonight, each with a reason, from films you can actually watch.',
      },
    ],
  },
  'into-the-light': {
    label: 'Into the Light: a journey through a projector',
    sections: [
      {
        kicker: 'Into the Light',
        heading: 'It starts with a spark.',
        body: 'Every title is prepared with care: a full quality ladder, clean subtitles and markers to skip the intro and the recap.',
      },
      {
        heading: 'Focused on the film.',
        body: 'Dark, quiet screens where the artwork carries the colour. Play is always the first thing you see.',
      },
      {
        heading: 'Light that finds you.',
        body: 'Rows that follow your moods, Continue Watching first, and a Top 10 for your country.',
      },
    ],
  },
  'the-tear': {
    label: 'The Tear: a journey into a cinema full of people',
    sections: [
      {
        kicker: 'The Tear',
        heading: 'Some scenes need a witness.',
        body: 'Movie Circles show what others felt at the exact moment you reach it, and never a second later. No spoilers.',
      },
      {
        heading: 'Your people, in sync.',
        body: 'Private watch parties by invite or code: everyone plays together, with live chat and reactions.',
      },
      {
        heading: 'Argue about the ending.',
        body: 'Groups with polls, spoiler tags and debates where every reply takes a side.',
      },
    ],
  },
  'one-pixel': {
    label: 'One Pixel: a journey into a phone screen',
    sections: [
      {
        kicker: 'One Pixel',
        heading: 'Built for the phone in your hand.',
        body: 'Adaptive streaming from 240p to 1080p starts at a safe quality and climbs as your connection allows.',
      },
      {
        heading: 'Your data, your call.',
        body: 'Data Saver, Standard, High or Best available, each with an estimate of the data it uses per hour.',
      },
      {
        heading: 'When the signal drops, the film doesn’t.',
        body: 'Playback recovers from dropped connections, and downloads wait for Wi-Fi or the night hours you choose.',
      },
      {
        heading: 'Efficient where it counts.',
        body: 'Phones that decode AV1 smoothly get it; every phone gets H.264.',
      },
    ],
  },
}
