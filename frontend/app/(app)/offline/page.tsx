import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'

import { DownloadsView } from '@/components/downloads/DownloadsView'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Downloads', robots: { index: false } }

export default function DownloadsPage() {
  if (!FEATURES.downloads) notFound()
  return (
    <Suspense fallback={null}>
      <DownloadsView />
    </Suspense>
  )
}
