import type { Metadata } from 'next'

import { NotMe } from '@/components/email/NotMe'

export const metadata: Metadata = { title: 'This wasn’t me', robots: { index: false } }

export default async function NotMePage({ searchParams }: PageProps<'/account/not-me'>) {
  const { token } = await searchParams
  return <NotMe token={typeof token === 'string' && token ? token : null} />
}
