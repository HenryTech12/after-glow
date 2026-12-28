import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { StudioOverview } from '@/components/studio/StudioOverview'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Overview' }

export default function Page() {
  // A deployed build has no overview stats yet (D-099): Studio opens on Titles.
  if (!FEATURES.studioInsights) redirect('/studio/titles')
  return <StudioOverview />
}
