import type { Metadata } from 'next'

import { StudioAds } from '@/components/studio/StudioAds'

export const metadata: Metadata = { title: 'Ads' }

export default function Page() {
  return <StudioAds />
}
