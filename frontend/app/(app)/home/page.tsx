import type { Metadata } from 'next'

import { HomeView } from '@/components/home/HomeView'
import { api } from '@/lib/api/server'
import { toHomeData } from '@/lib/home'

export const metadata: Metadata = { title: 'Home' }

// Mock builds: the feed is the same for everyone (personal rows render on the client), so the
// page is prerendered and refreshed every five minutes. With the catalogue live it depends on
// the viewer's territory and age limit, so it renders per request (lib/api/server.ts).
export const revalidate = 300

export default async function HomePage() {
  const feed = await api.home()
  return <HomeView data={toHomeData(feed)} />
}
