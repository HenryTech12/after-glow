import type { Metadata } from 'next'

import { GoogleSignIn } from '@/components/auth/GoogleSignIn'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Continue with Google', robots: { index: false } }

export default async function GooglePage({ searchParams }: PageProps<'/auth/google'>) {
  const { next } = await searchParams
  return <GoogleSignIn next={safeNext(next)} />
}
