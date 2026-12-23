import type { Metadata } from 'next'

import { PartyRoom } from '@/components/parties/PartyRoom'

export const metadata: Metadata = { title: 'Watch party', robots: { index: false } }

/** A party room, full screen like the player, outside the app shell. */
export default async function PartyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <main id="main" tabIndex={-1} className="outline-none">
      <PartyRoom id={id} />
    </main>
  )
}
