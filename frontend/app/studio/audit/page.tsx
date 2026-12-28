import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { AuditPage } from '@/components/studio/StudioPages'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Audit log' }

export default function Page() {
  if (!FEATURES.studioInsights) notFound()
  return <AuditPage />
}
