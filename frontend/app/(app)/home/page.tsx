import type { Metadata } from 'next'

import { HomeView } from '@/components/home/HomeView'
import { api } from '@/lib/api/client'
import { toHomeData } from '@/lib/home'

export const metadata: Metadata = { title: 'Home' }

// The catalogue feed is the same for everyone (personal rows render on the client), so the page
// is prerendered and refreshed every five minutes.
export const revalidate = 300

export default async function HomePage() {
  const feed = await api.home()
  return <HomeView data={toHomeData(feed)} />
}
