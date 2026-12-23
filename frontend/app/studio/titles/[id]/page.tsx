import type { Metadata } from 'next'

import { TitleEditor } from '@/components/studio/TitleEditor'

export const metadata: Metadata = { title: 'Edit title' }

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <TitleEditor id={id} />
}
