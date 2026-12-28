import type { Metadata } from 'next'

import { TitlePageView } from '@/components/title/TitlePageView'
import { TitleUnavailable, unavailableTitle } from '@/components/title/TitleUnavailable'
import { getTitleView } from '@/lib/api/server'

// Mock builds prerender and refresh every five minutes; with the catalogue live, the page reads
// the request (lib/api/server.ts) and renders per viewer: availability depends on who asks.
export const revalidate = 300

interface Props {
  params: Promise<{ id: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { title, blocked } = await getTitleView((await params).id)
  if (!title) return { title: unavailableTitle(blocked), robots: { index: false } }
  return { title: title.title, description: title.synopsis }
}

/** Direct loads of /title/[id] get the full page; in-app navigation opens the modal instead. */
export default async function TitlePage({ params }: Props) {
  const { title, blocked } = await getTitleView((await params).id)
  if (!title) return <TitleUnavailable blocked={blocked} titleId={(await params).id} />
  return <TitlePageView title={title} />
}
