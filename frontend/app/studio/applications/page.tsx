import type { Metadata } from 'next'

import { ProducerApplications } from '@/components/studio/ProducerApplications'

export const metadata: Metadata = { title: 'Applications' }

export default function Page() {
  return <ProducerApplications />
}
