import { TitleModal } from '@/components/title/TitleModal'
import { getTitleOr404 } from '@/lib/api/server'

interface Props {
  params: Promise<{ id: string }>
}

/** Intercepted /title/[id]: the detail opens as a modal over the page the user was on. */
export default async function TitleModalPage({ params }: Props) {
  const title = await getTitleOr404((await params).id)
  return <TitleModal title={title} />
}
