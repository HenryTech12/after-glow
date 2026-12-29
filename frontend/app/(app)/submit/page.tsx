import type { Metadata } from 'next'

import { SubmitFilm } from '@/components/onboarding/SubmitFilm'

export const metadata: Metadata = {
  title: 'Submit your film',
  description: 'Producers and rights holders: tell us about your film or series.',
}

export default function SubmitPage() {
  return <SubmitFilm />
}
