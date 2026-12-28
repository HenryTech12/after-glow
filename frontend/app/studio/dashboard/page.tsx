import type { Metadata } from 'next'

import { ProducerDashboard } from '@/components/studio/ProducerDashboard'

export const metadata: Metadata = { title: 'Dashboard' }

export default function Page() {
  return <ProducerDashboard />
}
