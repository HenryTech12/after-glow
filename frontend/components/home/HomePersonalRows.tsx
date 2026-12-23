'use client'

import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'

import { TitleCard } from '@/components/catalogue/TitleCard'
import { TitleRow } from '@/components/catalogue/TitleRow'
import { MotionRoot } from '@/components/motion/MotionRoot'
import { Icon } from '@/components/ui/Icon'
import { api } from '@/lib/api/client'
import { type TitleSummary, toCardTitle } from '@/lib/api/types'
import { watchHref } from '@/lib/catalogue'
import { timeLeft } from '@/lib/player/time'
import { useSession } from '@/lib/session'
import {
  type ContinueItem,
  continueWatching,
  episodeLabel,
  rehydrateProgress,
  useProgress,
} from '@/lib/store/progress'

// Home's personal rows (spec 8.3), loaded lazily and only for viewers with saved progress.

const MAX_CONTINUE = 20

const subscribeHydration = (notify: () => void) => useProgress.persist.onFinishHydration(notify)

function useHydratedEntries() {
  useEffect(rehydrateProgress, [])
  // Rehydration from localStorage finishes synchronously, so subscribe-then-read, not a flag
  // set by a listener that may attach after it fired.
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    () => useProgress.persist.hasHydrated(),
    () => false,
  )
  const entries = useProgress((s) => s.entries)
  return hydrated ? entries : null
}

type Load<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T }

/** Fetches with a retry handle; `key` changes refetch. */
function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; attempt: number; load: Load<T> }>({
    key: null,
    attempt: 0,
    load: { status: 'loading' },
  })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (key === null) return
    const ac = new AbortController()
    load(ac.signal)
      .then((data) => setState({ key, attempt, load: { status: 'ready', data } }))
      .catch(() => {
        if (!ac.signal.aborted) setState({ key, attempt, load: { status: 'error' } })
      })
    return () => ac.abort()
    // `load` is recreated each render; the key says when the request changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  const current: Load<T> =
    state.key === key && state.attempt === attempt ? state.load : { status: 'loading' }
  return [current, () => setAttempt((n) => n + 1)] as const
}

function RowError({ id, title, onRetry }: { id: string; title: string; onRetry: () => void }) {
  return (
    <TitleRow id={id} title={title}>
      <div className="flex h-full min-h-40 items-center gap-3">
        <p className="text-text-2">Could not load this row.</p>
        <button
          type="button"
          onClick={onRetry}
          className="border-border inline-flex min-h-11 items-center gap-2 rounded-full border px-4 font-medium hover:bg-white/10"
        >
          <Icon name="retry" className="size-4" />
          Retry
        </button>
      </div>
    </TitleRow>
  )
}

function continueReason(item: ContinueItem): string {
  const left = item.progress > 0 ? timeLeft(item.remaining_sec) : 'Next episode'
  return item.episode ? `${episodeLabel(item.episode)} · ${left}` : left
}

/** "Continue watching for {profile name}" (spec 8.3); guests, with no profile, get the plain title. */
export function continueTitle(profileName: string | null | undefined): string {
  const name = profileName?.trim()
  return name ? `Continue watching for ${name}` : 'Continue watching'
}

export function ContinueWatchingRow({ placeholder }: { placeholder: ReactNode }) {
  const session = useSession()
  const rowTitle = continueTitle(session.info.profile?.name)
  const entries = useHydratedEntries()
  const items = entries ? continueWatching(entries).slice(0, MAX_CONTINUE) : null
  const ids = items?.map((i) => i.title_id) ?? []
  const key = items ? ids.join(',') : null
  const [titles, retry] = useLoad(key, (signal) =>
    ids.length ? api.titles({ ids, limit: ids.length }, signal) : Promise.resolve(null),
  )
  if (!items) return placeholder
  if (items.length === 0) return null
  // Wait for the session too, so the row's title does not change after it appears.
  if (titles.status === 'loading' || session.status === 'loading') return placeholder
  if (titles.status === 'error') {
    return <RowError id="continue-watching" title={rowTitle} onRetry={retry} />
  }
  const byId = new Map((titles.data?.items ?? []).map((t) => [t.id, t]))
  const rows = items.flatMap((item) => {
    const t = byId.get(item.title_id)
    return t ? [{ item, t }] : []
  })
  if (rows.length === 0) return null
  return (
    <MotionRoot>
      <TitleRow id="continue-watching" title={rowTitle} itemClassName="w-64 sm:w-72">
        {rows.map(({ item, t }) => (
          <TitleCard
            key={t.id}
            title={toCardTitle(t)}
            variant="card16x9"
            context="continue"
            progress={item.progress}
            reason={continueReason(item)}
            playHref={
              item.episode
                ? `${watchHref(t)}?episode=${encodeURIComponent(item.episode.id)}`
                : watchHref(t)
            }
            sizes="(min-width: 640px) 288px, 256px"
          />
        ))}
      </TitleRow>
    </MotionRoot>
  )
}

export function BecauseYouWatchedRow({ placeholder }: { placeholder: ReactNode }) {
  const entries = useHydratedEntries()
  const latest = entries?.[0] ?? null
  const key = entries ? (latest?.title_id ?? '') : null
  const [result, retry] = useLoad(key, async (signal) => {
    if (!latest) return null
    const [source, similar] = await Promise.all([
      api.title(latest.title_id, signal),
      api.similar(latest.title_id, signal),
    ])
    return { source, similar: similar.items }
  })
  if (!entries) return placeholder
  if (!latest) return null
  if (result.status === 'loading') return placeholder
  if (result.status === 'error') {
    return <RowError id="because-you-watched" title="Because you watched" onRetry={retry} />
  }
  if (!result.data || result.data.similar.length === 0) return null
  const { source, similar } = result.data
  const heading = `Because you watched ${source.title}`
  return (
    <MotionRoot>
      <TitleRow id="because-you-watched" title={heading}>
        {similar.map((t: TitleSummary) => (
          <TitleCard
            key={t.id}
            title={toCardTitle(t)}
            context="because"
            reason={`Because you watched ${source.title}`}
            sizes="(min-width: 640px) 176px, 144px"
          />
        ))}
      </TitleRow>
    </MotionRoot>
  )
}
