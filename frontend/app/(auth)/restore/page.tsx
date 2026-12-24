import type { Metadata } from 'next'

import { RestoreAccount } from '@/components/auth/RestoreAccount'

export const metadata: Metadata = { title: 'Keep your account', robots: { index: false } }

export default async function RestorePage({ searchParams }: PageProps<'/restore'>) {
  const { token, scheduled } = await searchParams
  return (
    <RestoreAccount
      token={typeof token === 'string' && token ? token : null}
      scheduled={typeof scheduled === 'string' ? scheduled : null}
    />
  )
}
