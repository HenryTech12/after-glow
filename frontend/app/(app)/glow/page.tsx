import type { Metadata } from 'next'
import { Suspense } from 'react'

import { GlowView } from '@/components/glow/GlowView'

export const metadata: Metadata = { title: 'Glow' }

export default function GlowPage() {
  return (
    <Suspense fallback={null}>
      <GlowView />
    </Suspense>
  )
}
