import type { Metadata } from 'next'

import { AuditPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'Audit log' }

export default function Page() {
  return <AuditPage />
}
