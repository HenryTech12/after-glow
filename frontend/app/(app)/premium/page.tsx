import type { Metadata } from 'next'

import { PremiumView } from '@/components/billing/PremiumView'

export const metadata: Metadata = { title: 'Premium' }

export default function PremiumPage() {
  return <PremiumView />
}
