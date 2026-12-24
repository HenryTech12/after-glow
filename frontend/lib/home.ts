import type { HeroItem } from '@/components/3d/HeroStage'
import type { CardTitle, HomeFeed, TitleSummary } from '@/lib/api/types'
import { toCardTitle } from '@/lib/api/types'
import { describeArt } from '@/lib/art/meta'
import { artSeed, formatRuntime } from '@/lib/catalogue'

/**
 * The compact view model Home sends to the browser. The feed's full title objects (languages,
 * moods, flags…) would be serialised into the page for every card; cards need six fields.
 */
export interface HomeData {
  hero: { id: string; item: HeroItem }[]
  top10: { title: string; items: { rank: number; card: CardTitle }[] }
  moments: { id: string; card: CardTitle; at: string; live: number; level: number }[]
  rows: { slug: string; title: string; items: CardTitle[] }[]
}

function heroTags(t: TitleSummary): string[] {
  const length =
    t.kind === 'series'
      ? `${t.seasons_count ?? 1} season${t.seasons_count === 1 ? '' : 's'}`
      : formatRuntime(t.runtime_min)
  return [String(t.year), ...t.genres.slice(0, 2).map((g) => g.name), length, t.age_rating]
}

export function formatClock(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const mm = String(m).padStart(h ? 2 : 1, '0')
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

export function toHomeData(feed: HomeFeed): HomeData {
  return {
    hero: feed.hero.map((h) => ({
      id: h.title.id,
      item: {
        seed: artSeed(h.title),
        treatment: describeArt(artSeed(h.title)).treatment,
        synopsis: h.title.synopsis,
        tags: heroTags(h.title),
        badge: h.badge,
        watchingNow: h.watching_now,
      },
    })),
    top10: {
      title: `Top 10 in ${feed.top10.country_name} today`,
      items: feed.top10.items.map((i) => ({ rank: i.rank, card: toCardTitle(i.title) })),
    },
    moments: feed.moments.map((m) => ({
      id: m.id,
      card: toCardTitle(m.title),
      at: formatClock(m.at_sec),
      live: m.live_count,
      level: m.reaction_level,
    })),
    rows: feed.rows.map((r) => ({ slug: r.slug, title: r.title, items: r.items.map(toCardTitle) })),
  }
}
