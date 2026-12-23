import type { Metadata } from 'next'

import { OnboardingView } from '@/components/auth/OnboardingView'
import { safeNext } from '@/lib/auth/redirect'

export const metadata: Metadata = { title: 'Set up your profile', robots: { index: false } }

export default async function OnboardingPage({ searchParams }: PageProps<'/onboarding'>) {
  const { next } = await searchParams
  return <OnboardingView next={safeNext(next)} />
}
