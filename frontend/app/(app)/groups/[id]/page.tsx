import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { GroupView } from '@/components/community/GroupView'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Group', robots: { index: false } }

export default async function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  if (!FEATURES.community) notFound()
  const { id } = await params
  return <GroupView id={id} />
}
