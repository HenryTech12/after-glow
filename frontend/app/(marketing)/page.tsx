import type { Metadata } from 'next'
import Link from 'next/link'
import { InlineScript } from '@/components/ui/InlineScript'

import { CinemaHall } from '@/components/3d/CinemaHall'
import { Localized } from '@/components/marketing/Localized'
import { ScrollJourney } from '@/components/marketing/ScrollJourney'
import { Splash, splashScript } from '@/components/marketing/Splash'
import { TiltCard } from '@/components/marketing/TiltCard'
import { BRAND_DESCRIPTION, BRAND_NAME, BRAND_TAGLINE } from '@/lib/brand'
import { rasterUrl } from '@/lib/art/meta'
import { JOURNEYS } from '@/lib/journeys/content'

export const metadata: Metadata = {
  title: { absolute: `${BRAND_NAME}: ${BRAND_TAGLINE}` },
  description: BRAND_DESCRIPTION,
}

// Signed-in visitors go straight to the app; the hint is set before paint by the root layout.
const signedInRedirect = `(function(){if(document.documentElement.hasAttribute('data-signed'))location.replace('/home')})()`

const FEATURES = [
  {
    href: '/together',
    title: 'Movie Circles',
    icon: '◎',
    body: 'Comments that appear at the moment they were written, so nobody spoils the ending.',
  },
  {
    href: '/together',
    title: 'Private watch parties',
    icon: '▶',
    body: 'Invite friends or share a code. Everyone plays in sync, with chat and reactions.',
  },
  {
    href: '/together',
    title: 'Groups and debates',
    icon: '⚑',
    body: 'Polls, spoiler tags and hot takes where every reply picks a side.',
  },
  {
    href: '/experience',
    title: 'Glow',
    icon: '✦',
    body: 'Say how you want to feel tonight and get three picks, each with a reason.',
  },
]

function GetStarted({ id }: { id: string }) {
  return (
    <form action="/signup" method="get" className="flex w-full max-w-md flex-col gap-2 sm:flex-row">
      <label htmlFor={id} className="sr-only">
        <Localized k="email" />
      </label>
      <input
        id={id}
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        required
        placeholder="you@example.com"
        className="bg-surface/90 border-border min-h-12 flex-1 rounded-full border px-5 text-base"
      />
      <button
        type="submit"
        className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold"
      >
        <Localized k="start" />
      </button>
    </form>
  )
}

/** The signed-out home (spec 8.1, 9): cinema hall, sign-up, Frame by Frame, features. */
export default function Landing() {
  const fbf = JOURNEYS['frame-by-frame']
  return (
    <>
      <InlineScript code={signedInRedirect} />
      <InlineScript code={splashScript} />
      <Splash />
      <CinemaHall
        className="min-h-dvh"
        screenImage={rasterUrl('saffron-rhythm', 'backdrop', 1280, 'webp')}
      >
        <div className="page-gutter flex min-h-dvh flex-col items-center justify-end gap-5 pt-24 pb-16 text-center">
          <h1 className="font-display max-w-3xl text-4xl leading-tight font-extrabold text-balance drop-shadow-[0_4px_18px_rgb(0_0_0/0.9)] sm:text-6xl">
            <Localized k="headline" />
          </h1>
          <p className="text-gold-text text-lg">
            <Localized k="tagline" />
          </p>
          <GetStarted id="hero-email" />
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Link
              href="/auth/google"
              className="border-border bg-surface/70 inline-flex min-h-11 items-center rounded-full border px-5 text-sm font-medium hover:bg-white/10"
            >
              Continue with Google
            </Link>
            <Link
              href="/home"
              className="inline-flex min-h-11 items-center rounded-full px-5 text-sm font-medium underline-offset-4 hover:underline"
            >
              <Localized k="browse" />
            </Link>
          </div>
          <a href="#features" className="text-text-2 text-sm underline-offset-4 hover:underline">
            Skip to what’s inside
          </a>
        </div>
      </CinemaHall>
      <ScrollJourney
        id="frame-by-frame"
        label={fbf.label}
        sections={fbf.sections}
        end={
          <div className="flex flex-col items-center gap-4 text-center">
            <p className="font-display text-4xl font-extrabold md:text-5xl">Step into the light.</p>
            <GetStarted id="journey-email" />
          </div>
        }
      />
      <section
        id="features"
        aria-labelledby="features-h"
        className="page-gutter mx-auto flex max-w-6xl flex-col gap-6 py-20"
      >
        <h2 id="features-h" className="font-display text-3xl font-extrabold md:text-4xl">
          More than a place to press play
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <TiltCard key={f.title} href={f.href} title={f.title} icon={f.icon}>
              {f.body}
            </TiltCard>
          ))}
        </div>
      </section>
      <section
        aria-labelledby="final-h"
        className="page-gutter flex flex-col items-center gap-5 py-20 text-center"
      >
        <h2 id="final-h" className="font-display max-w-2xl text-4xl font-extrabold text-balance">
          Your next favourite film is already waiting.
        </h2>
        <GetStarted id="final-email" />
        <Link href="/home" className="text-text-2 text-sm underline-offset-4 hover:underline">
          <Localized k="browse" />
        </Link>
      </section>
    </>
  )
}
