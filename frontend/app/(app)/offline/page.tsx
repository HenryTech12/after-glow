import type { Metadata } from 'next'
import { Suspense } from 'react'

import { DownloadsView } from '@/components/downloads/DownloadsView'

export const metadata: Metadata = { title: 'Downloads', robots: { index: false } }

export default function DownloadsPage() {
  return (
    <Suspense fallback={null}>
      <DownloadsView />
    </Suspense>
  )
}
