import type { Metadata } from 'next'

import { HealthPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'System health' }

export default function Page() {
  return <HealthPage />
}
