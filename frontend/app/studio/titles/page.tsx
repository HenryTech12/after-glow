import type { Metadata } from 'next'
import { Suspense } from 'react'

import { StudioTitles } from '@/components/studio/StudioTitles'

export const metadata: Metadata = { title: 'Titles' }

export default function Page() {
  return (
    <Suspense fallback={null}>
      <StudioTitles />
    </Suspense>
  )
}
