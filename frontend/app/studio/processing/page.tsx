import type { Metadata } from 'next'

import { ProcessingPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'Processing' }

export default function Page() {
  return <ProcessingPage />
}
