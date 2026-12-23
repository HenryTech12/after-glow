import type { Metadata } from 'next'

import { VerifyEmail } from '@/components/auth/VerifyEmail'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Verify your email', robots: { index: false } }

export default async function VerifyPage({ searchParams }: PageProps<'/verify'>) {
  const { token, next } = await searchParams
  return (
    <VerifyEmail token={typeof token === 'string' && token ? token : null} next={safeNext(next)} />
  )
}
