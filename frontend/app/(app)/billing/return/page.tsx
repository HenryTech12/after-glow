import type { Metadata } from 'next'
import { Suspense } from 'react'

import { BillingReturn } from '@/components/billing/BillingReturn'

export const metadata: Metadata = { title: 'Payment', robots: { index: false } }

export default function BillingReturnPage() {
  return (
    <Suspense fallback={null}>
      <BillingReturn />
    </Suspense>
  )
}
