import type { Metadata } from 'next'

import { TitlePageView } from '@/components/title/TitlePageView'
import { getTitleOr404 } from '@/lib/api/server'

export const revalidate = 300

interface Props {
  params: Promise<{ id: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const title = await getTitleOr404((await params).id)
  return { title: title.title, description: title.synopsis }
}

/** Direct loads of /title/[id] get the full page; in-app navigation opens the modal instead. */
export default async function TitlePage({ params }: Props) {
  const title = await getTitleOr404((await params).id)
  return <TitlePageView title={title} />
}
