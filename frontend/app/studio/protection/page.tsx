import type { Metadata } from 'next'

import { StudioProtection } from '@/components/studio/StudioProtection'

export const metadata: Metadata = { title: 'Protection' }

export default function Page() {
  return <StudioProtection />
}
