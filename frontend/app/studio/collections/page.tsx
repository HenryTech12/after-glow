import type { Metadata } from 'next'

import { CollectionsPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'Collections' }

export default function Page() {
  return <CollectionsPage />
}
