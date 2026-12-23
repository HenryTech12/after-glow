import type { Metadata } from 'next'

import { ResetPasswordForm } from '@/components/auth/PasswordForms'

export const metadata: Metadata = { title: 'Choose a new password', robots: { index: false } }

export default async function ResetPage({ searchParams }: PageProps<'/reset'>) {
  const { token } = await searchParams
  return <ResetPasswordForm token={typeof token === 'string' && token ? token : null} />
}
