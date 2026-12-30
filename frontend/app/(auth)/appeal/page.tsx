import type { Metadata } from 'next'

import { AppealForm } from '@/components/protection/AppealForm'

export const metadata: Metadata = { title: 'Appeal a decision', robots: { index: false } }

export default async function AppealPage({ searchParams }: PageProps<'/appeal'>) {
  const { token } = await searchParams
  return <AppealForm token={typeof token === 'string' && token ? token : null} />
}
