import type { Metadata } from 'next'

import { SettingsView } from '@/components/settings/SettingsView'

export const metadata: Metadata = { title: 'Profile and settings', robots: { index: false } }

export default function SettingsPage() {
  return <SettingsView />
}
