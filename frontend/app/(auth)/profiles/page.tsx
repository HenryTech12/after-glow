import type { Metadata } from 'next'

import { ProfilesView } from '@/components/auth/ProfilesView'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Who’s watching?', robots: { index: false } }

export default async function ProfilesPage({ searchParams }: PageProps<'/profiles'>) {
  const { next } = await searchParams
  return <ProfilesView next={safeNext(next)} />
}
