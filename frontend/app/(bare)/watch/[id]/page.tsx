import type { Metadata } from 'next'

import { WatchView } from '@/components/player/WatchView'
import { TitleUnavailable, unavailableTitle } from '@/components/title/TitleUnavailable'
import { getTitleView } from '@/lib/api/server'

interface Props {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { title, blocked } = await getTitleView((await params).id)
  return {
    title: title ? `Watch ${title.title}` : unavailableTitle(blocked),
    robots: { index: false },
  }
}

/** The player, full screen and outside the app shell (no navigation bars). */
export default async function WatchPage({ params, searchParams }: Props) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const { title, blocked } = await getTitleView(id)
  if (!title) {
    return (
      <main id="main" tabIndex={-1} className="outline-none">
        <TitleUnavailable blocked={blocked} titleId={id} />
      </main>
    )
  }
  const episode = typeof sp.episode === 'string' && sp.episode ? sp.episode : null
  const t = typeof sp.t === 'string' ? Number(sp.t) : Number.NaN
  return (
    <main id="main" tabIndex={-1} className="outline-none">
      <WatchView
        // A new episode is a new playback: fresh state, fresh session.
        key={episode ?? 'start'}
        title={title}
        episodeParam={episode}
        startParam={Number.isFinite(t) && t >= 0 ? t : null}
      />
    </main>
  )
}
