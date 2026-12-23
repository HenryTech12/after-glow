import type { Metadata } from 'next'

import { SignupForm } from '@/components/auth/SignupForm'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Create your account', robots: { index: false } }

export default async function SignupPage({ searchParams }: PageProps<'/signup'>) {
  const { next, email } = await searchParams
  return (
    <SignupForm
      next={safeNext(next)}
      email={typeof email === 'string' ? email.slice(0, 200) : ''}
    />
  )
}
