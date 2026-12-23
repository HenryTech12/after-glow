import type { Metadata } from 'next'

import { UsersPage } from '@/components/studio/StudioPages'

export const metadata: Metadata = { title: 'Users and roles' }

export default function Page() {
  return <UsersPage />
}
