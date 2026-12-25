import { TitleModal } from '@/components/title/TitleModal'
import { getTitleView } from '@/lib/api/server'

interface Props {
  params: Promise<{ id: string }>
}

/** Intercepted /title/[id]: the detail opens as a modal over the page the user was on. A title
 * this viewer may not watch opens no modal; the full page (a reload) explains why. */
export default async function TitleModalPage({ params }: Props) {
  const { title } = await getTitleView((await params).id)
  return title ? <TitleModal title={title} /> : null
}
