import type { Metadata } from 'next'

import { LoginForm } from '@/components/auth/LoginForm'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Sign in', robots: { index: false } }

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { next, error } = await searchParams
  return <LoginForm next={safeNext(next)} error={typeof error === 'string' ? error : undefined} />
}
