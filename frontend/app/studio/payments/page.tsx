import type { Metadata } from 'next'

import { StudioPayments } from '@/components/studio/StudioPayments'

export const metadata: Metadata = { title: 'Payments' }

export default function Page() {
  return <StudioPayments />
}
