import type { Metadata } from 'next'

import { MyRequests } from '@/components/requests/MyRequests'

export const metadata: Metadata = { title: 'My requests', robots: { index: false } }

type Props = { searchParams: Promise<{ q?: string | string[]; title?: string | string[] }> }

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

/** ?q= prefills "Request this film" (from an empty search); ?title= asks for a catalogue title
 * the viewer's region doesn't have yet (from its title page). */
export default async function RequestsPage({ searchParams }: Props) {
  const sp = await searchParams
  return <MyRequests text={one(sp.q).slice(0, 120)} titleId={one(sp.title).slice(0, 80)} />
}
