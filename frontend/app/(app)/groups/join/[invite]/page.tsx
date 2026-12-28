import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { GroupInvite } from '@/components/community/GroupView'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Group invite', robots: { index: false } }

export default async function GroupInvitePage({ params }: { params: Promise<{ invite: string }> }) {
  if (!FEATURES.community) notFound()
  const { invite } = await params
  return <GroupInvite invite={decodeURIComponent(invite)} />
}
