import type { Metadata } from 'next'
import { Suspense } from 'react'

import { PartiesHub } from '@/components/parties/PartiesHub'

export const metadata: Metadata = { title: 'Watch parties', robots: { index: false } }

export default function PartiesPage() {
  return (
    <Suspense>
      <PartiesHub />
    </Suspense>
  )
}
