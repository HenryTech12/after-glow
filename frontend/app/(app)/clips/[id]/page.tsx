import type { Metadata } from 'next'

import { ClipView } from '@/components/clips/ClipView'

export const metadata: Metadata = { title: 'Clip' }

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ClipView id={id} />
}
