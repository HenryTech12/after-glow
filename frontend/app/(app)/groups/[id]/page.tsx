import type { Metadata } from 'next'

import { GroupView } from '@/components/community/GroupView'

export const metadata: Metadata = { title: 'Group', robots: { index: false } }

export default async function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <GroupView id={id} />
}
