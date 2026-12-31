import type { Metadata } from 'next'

import { EmailPreferences } from '@/components/email/EmailPreferences'

export const metadata: Metadata = { title: 'Email preferences', robots: { index: false } }

export default async function EmailPreferencesPage({
  searchParams,
}: PageProps<'/email/preferences'>) {
  const { token, unsubscribe } = await searchParams
  return (
    <EmailPreferences
      token={typeof token === 'string' && token ? token : null}
      confirmUnsubscribe={unsubscribe === '1'}
    />
  )
}
