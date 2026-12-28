import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'

import { CommunityHub } from '@/components/community/CommunityHub'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Community', robots: { index: false } }

export default function CommunityPage() {
  if (!FEATURES.community) notFound()
  return (
    <Suspense fallback={null}>
      <CommunityHub />
    </Suspense>
  )
}
