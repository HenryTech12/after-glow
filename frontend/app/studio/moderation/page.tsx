import type { Metadata } from 'next'

import { ModerationPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'Moderation' }

export default function Page() {
  return <ModerationPage />
}
