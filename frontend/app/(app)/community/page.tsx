import type { Metadata } from 'next'
import { Suspense } from 'react'

import { CommunityHub } from '@/components/community/CommunityHub'

export const metadata: Metadata = { title: 'Community', robots: { index: false } }

export default function CommunityPage() {
  return (
    <Suspense fallback={null}>
      <CommunityHub />
    </Suspense>
  )
}
