import type { Metadata } from 'next'

import { StudioPayouts } from '@/components/studio/StudioPayouts'

export const metadata: Metadata = { title: 'Payouts' }

export default function Page() {
  return <StudioPayouts />
}
