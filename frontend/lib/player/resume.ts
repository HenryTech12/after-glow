import type { EpisodeRef, TitleDetail } from '@/lib/api/types'
import { watchHref } from '@/lib/catalogue'
import { episodeLabel, MIN_RESUME_SEC, type ProgressEntry } from '@/lib/store/progress'

export interface ResumeTarget {
  /** "Resume", "Resume S1:E3", "Play S1:E4" */
  label: string
  href: string
  /** 0–1, for the bar under the button; 0 when starting a new episode. */
  progress: number
  remaining_sec: number
  episode: EpisodeRef | null
}

const episodeHref = (slug: string, e: EpisodeRef) =>
  `${watchHref({ slug })}?episode=${encodeURIComponent(e.id)}`

/**
 * What the title page's main button does for a viewer with saved progress: resume the movie or
 * episode in progress, or move on to the next episode once one is finished. null means a plain
 * Play from the start (no progress, finished movie, or finished final episode).
 */
export function resumeTarget(
  title: TitleDetail,
  entry: ProgressEntry | undefined,
): ResumeTarget | null {
  if (!entry || entry.title_id !== title.id) return null
  if (!entry.finished && entry.position_sec >= MIN_RESUME_SEC) {
    const progress = entry.duration_sec > 0 ? entry.position_sec / entry.duration_sec : 0
    return {
      label: entry.episode ? `Resume ${episodeLabel(entry.episode)}` : 'Resume',
      href: entry.episode ? episodeHref(title.slug, entry.episode) : watchHref(title),
      progress,
      remaining_sec: Math.max(0, entry.duration_sec - entry.position_sec),
      episode: entry.episode,
    }
  }
  if (entry.finished && entry.next_episode) {
    return {
      label: `Play ${episodeLabel(entry.next_episode)}`,
      href: episodeHref(title.slug, entry.next_episode),
      progress: 0,
      remaining_sec: 0,
      episode: entry.next_episode,
    }
  }
  return null
}
