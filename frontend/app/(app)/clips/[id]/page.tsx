import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ClipView } from '@/components/clips/ClipView'
import { FEATURES } from '@/lib/features'

export const metadata: Metadata = { title: 'Clip' }

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  if (!FEATURES.clips) notFound()
  const { id } = await params
  return <ClipView id={id} />
}
