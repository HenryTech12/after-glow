import type { Metadata } from 'next'

import { RequestsDemand } from '@/components/studio/RequestsDemand'

export const metadata: Metadata = { title: 'Requests' }

export default function Page() {
  return <RequestsDemand />
}
