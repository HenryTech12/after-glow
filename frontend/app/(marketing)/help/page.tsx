import type { Metadata } from 'next'
import Link from 'next/link'

import { Prose } from '@/components/marketing/Prose'
import { BRAND_NAME } from '@/lib/brand'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Help' }

// Offline downloads are answered only where the feature is built (D-099).
const OFFLINE: { q: string; a: React.ReactNode }[] = FEATURES.downloads
  ? [
      {
        q: 'Can I watch offline?',
        a: (
          <>
            On titles whose rights allow it, choose Download and pick a quality. Downloads wait for
            Wi-Fi unless you change that, expire after 30 days and can be renewed. See{' '}
            <Link href="/offline">Downloads</Link>.
          </>
        ),
      },
    ]
  : []

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Do I need an account?',
    a: (
      <>
        No. You can browse, search, watch trailers, ask Glow and play titles marked free to watch.
        An account adds comments, groups, watch parties, downloads and syncing across devices.
        Anything you saved as a guest moves to your new account.
      </>
    ),
  },
  {
    q: 'How do I use less data?',
    a: (
      <>
        Choose Data Saver in <Link href="/settings">Settings</Link> or from the quality menu in the
        player. Each mode shows an estimate of the data it uses per hour. Data Saver also turns off
        autoplay and motion effects.
      </>
    ),
  },
  {
    q: 'How do watch parties work?',
    a: (
      <>
        Parties are private. You join by accepting an invite or entering a code in the form
        GLOW-XXXX-XXXX on the <Link href="/parties">Watch Parties</Link> page. Everyone plays from
        their own connection, kept in sync with the host.
      </>
    ),
  },
  {
    q: 'Why does a title say it is not available?',
    a: (
      <>
        Each title is licensed for certain countries, ages and dates. We only show what you are
        allowed to watch where you are.
      </>
    ),
  },
  {
    q: 'What are Movie Circles?',
    a: (
      <>
        Every title has a circle: comments stamped with the moment in the film. You only see
        comments up to where you are, so nothing is spoiled. Your comments are private unless you
        choose otherwise in Settings.
      </>
    ),
  },
  ...OFFLINE,
]

export default function HelpPage() {
  return (
    <Prose title="Help" intro={`Answers to the questions people ask most about ${BRAND_NAME}.`}>
      {FAQ.map((f) => (
        <section key={f.q}>
          <h2>{f.q}</h2>
          <p className="mt-2">{f.a}</p>
        </section>
      ))}
    </Prose>
  )
}
