import type { Metadata } from 'next'

import { GroupInvite } from '@/components/community/GroupView'

export const metadata: Metadata = { title: 'Group invite', robots: { index: false } }

export default async function GroupInvitePage({ params }: { params: Promise<{ invite: string }> }) {
  const { invite } = await params
  return <GroupInvite invite={decodeURIComponent(invite)} />
}
