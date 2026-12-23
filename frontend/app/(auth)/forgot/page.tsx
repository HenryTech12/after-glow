import type { Metadata } from 'next'

import { ForgotPasswordForm } from '@/components/auth/PasswordForms'

export const metadata: Metadata = { title: 'Reset your password', robots: { index: false } }

export default function ForgotPage() {
  return <ForgotPasswordForm />
}
