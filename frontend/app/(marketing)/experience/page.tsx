import type { Metadata } from 'next'
import Link from 'next/link'

import { ScrollJourney } from '@/components/marketing/ScrollJourney'
import { JOURNEYS } from '@/lib/journeys/content'

const journey = JOURNEYS['into-the-light']

export const metadata: Metadata = {
  title: 'Into the Light',
  description: journey.sections[0]!.body,
}

/** Scroll-driven page (spec 9): one continuous journey, ending in sign-up. */
export default function Page() {
  return (
    <>
      <a
        href="#signup"
        className="bg-surface/90 fixed right-4 bottom-4 z-(--z-nav) inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold shadow-lg"
      >
        Skip to sign up
      </a>
      <h1 className="sr-only">{journey.label}</h1>
      <ScrollJourney
        id="into-the-light"
        label={journey.label}
        sections={journey.sections}
        priority
        end={
          <div id="signup" className="flex flex-col items-center gap-5 text-center">
            <p className="font-display text-4xl font-extrabold md:text-5xl">
              Cinema, carefully made.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href="/signup"
                className="bg-accent hover:bg-accent-hover inline-flex min-h-12 items-center rounded-full px-6 font-semibold"
              >
                Create a free account
              </Link>
              <Link
                href="/home"
                className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10"
              >
                Browse first
              </Link>
            </div>
          </div>
        }
      />
    </>
  )
}
