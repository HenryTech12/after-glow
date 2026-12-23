'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { circlesApi } from '@/lib/api/circles'
import type { CircleComment, CircleThread, CircleWindow, RealtimeMessage } from '@/lib/api/types'
import { formatClock } from '@/lib/player/time'
import { subscribe } from '@/lib/realtime'
import { useSession } from '@/lib/session'

/** Refetch when the viewer has moved on this many seconds. */
const STEP_SEC = 5
const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const

export interface CirclePanelProps {
  titleId: string
  episodeId: string | null
  /** Where the viewer is: nothing after this moment is shown. */
  position: number
  duration: number
  /** In the player: jump to a comment's moment. On a title page, links go to the player. */
  onSeek?: (t: number) => void
  seekHref?: (t: number) => string
  /** Floating reactions in the player: each reaction from the circle's channel. */
  onReaction?: (emoji: string) => void
  onViewers?: (n: number) => void
  onClose?: () => void
  compact?: boolean
}

function CommentItem({
  c,
  onSeek,
  seekHref,
  onLike,
  onDelete,
  signedIn,
}: {
  c: CircleComment
  onSeek?: (t: number) => void
  seekHref?: (t: number) => string
  onLike: (c: CircleComment) => void
  onDelete: (c: CircleComment) => void
  signedIn: boolean
}) {
  const [revealed, setRevealed] = useState(false)
  const stamp = formatClock(c.movie_time_sec)
  const name = c.mine ? 'You' : (c.author?.name ?? 'Anonymous')
  return (
    <li className="flex gap-2.5">
      {c.author ? (
        <PersonAvatar person={c.author} size="xs" />
      ) : (
        <span
          aria-hidden="true"
          className="bg-surface-2 text-muted grid size-7 shrink-0 place-items-center rounded-full text-xs"
        >
          ?
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-semibold">{name}</span>
          {c.thread === 'scene' &&
            (onSeek ? (
              <button
                type="button"
                onClick={() => onSeek(c.movie_time_sec)}
                aria-label={`Jump to ${stamp}`}
                className="text-accent-text min-h-8 text-xs font-semibold tabular-nums hover:underline"
              >
                {stamp}
              </button>
            ) : seekHref ? (
              <Link
                href={seekHref(c.movie_time_sec)}
                className="text-accent-text text-xs font-semibold tabular-nums hover:underline"
              >
                {stamp}
              </Link>
            ) : null)}
          {c.top && <span className="text-gold-text text-xs font-semibold">Top comment</span>}
          {c.visibility === 'private' && <span className="text-muted text-xs">Only you</span>}
        </p>
        {c.spoiler && !revealed ? (
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="bg-surface-2 text-text-2 mt-1 min-h-9 rounded-lg px-3 text-sm"
          >
            Spoiler · Tap to reveal
          </button>
        ) : (
          <p className="text-sm break-words">{c.text}</p>
        )}
        <div className="mt-0.5 flex items-center gap-3">
          <button
            type="button"
            disabled={!signedIn}
            aria-pressed={c.liked}
            aria-label={`Like (${c.likes})`}
            onClick={() => onLike(c)}
            className={`min-h-8 text-xs font-medium disabled:opacity-60 ${c.liked ? 'text-accent-text' : 'text-text-2 hover:text-text'}`}
          >
            ♥ {c.likes}
          </button>
          {c.mine && (
            <button
              type="button"
              onClick={() => onDelete(c)}
              className="text-text-2 hover:text-text min-h-8 text-xs"
            >
              Delete
            </button>
          )}
        </div>
      </div>
    </li>
  )
}

/**
 * A title's Movie Circle (spec 8.8): comments up to the viewer's moment, the rest counted and
 * hidden; "After the credits" once the film is (nearly) finished.
 */
export function CirclePanel({
  titleId,
  episodeId,
  position,
  duration,
  onSeek,
  seekHref,
  onReaction,
  onViewers,
  onClose,
  compact = false,
}: CirclePanelProps) {
  const { info } = useSession()
  const signedIn = !!info.user
  const textId = useId()
  const [thread, setThread] = useState<CircleThread>('scene')
  const [finishedByChoice, setFinishedByChoice] = useState(false)
  const finished = finishedByChoice || (duration > 0 && position >= duration * 0.9)
  const [data, setData] = useState<CircleWindow | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [live, setLive] = useState<CircleComment[]>([])
  const [text, setText] = useState('')
  const [spoiler, setSpoiler] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const pending = useRef<Record<string, number>>({})
  const step = Math.floor(position / STEP_SEC)

  useEffect(() => {
    const ac = new AbortController()
    circlesApi
      .window(
        titleId,
        {
          // One step ahead, filtered below to the exact moment, so comments appear on time.
          to: thread === 'after_credits' ? duration : (step + 1) * STEP_SEC,
          thread,
          episode_id: episodeId,
          unlocked: finished,
        },
        ac.signal,
      )
      .then((w) => {
        setData(w)
        setLoadError(false)
        setLive([])
        onViewers?.(w.viewers)
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoadError(true)
      })
    return () => ac.abort()
  }, [titleId, episodeId, thread, step, finished, tick, duration, onViewers])

  // New comments and reactions while the circle is open.
  useEffect(
    () =>
      subscribe(`circle:${titleId}`, (m: RealtimeMessage) => {
        if (m.type === 'comment') {
          const c = m.comment
          setLive((list) => (list.some((x) => x.id === c.id) ? list : [...list, c]))
        } else if (m.type === 'reaction') {
          onReaction?.(m.emoji)
        }
      }),
    [titleId, onReaction],
  )

  // Reactions are sent in batches, at most every 2 seconds.
  useEffect(() => {
    const id = setInterval(() => {
      const counts = pending.current
      if (!Object.keys(counts).length) return
      pending.current = {}
      circlesApi.react(titleId, counts).catch(() => undefined)
    }, 2000)
    return () => clearInterval(id)
  }, [titleId])

  const react = (emoji: string) => {
    pending.current[emoji] = (pending.current[emoji] ?? 0) + 1
    onReaction?.(emoji)
  }

  const reload = useCallback(() => setTick((n) => n + 1), [])

  const seen = new Set(data?.items.map((c) => c.id))
  const reached = (c: CircleComment) => thread === 'after_credits' || c.movie_time_sec <= position
  const aheadInWindow = (data?.items ?? []).filter((c) => !reached(c)).length
  const items = [
    ...(data?.items ?? []).filter(reached),
    ...live.filter(
      (c) =>
        !seen.has(c.id) &&
        c.thread === thread &&
        (thread === 'after_credits' || c.movie_time_sec <= position),
    ),
  ].sort((a, b) => a.movie_time_sec - b.movie_time_sec)
  const laterLive = live.filter(
    (c) => !seen.has(c.id) && c.thread === 'scene' && c.movie_time_sec > position,
  ).length

  const like = async (c: CircleComment) => {
    try {
      const r = await circlesApi.like(c.id, !c.liked)
      setData((d) => d && { ...d, items: d.items.map((x) => (x.id === c.id ? { ...x, ...r } : x)) })
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not like that.')
    }
  }
  const remove = async (c: CircleComment) => {
    try {
      await circlesApi.remove(c.id)
      reload()
    } catch {
      setMessage('Could not delete that comment.')
    }
  }
  const post = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    setBusy(true)
    setMessage(null)
    try {
      const c = await circlesApi.post(titleId, {
        text: text.trim(),
        movie_time_sec: thread === 'after_credits' ? duration : position,
        spoiler,
        thread,
        episode_id: episodeId,
      })
      setText('')
      setSpoiler(false)
      setLive((list) => [...list, c])
      setMessage(
        c.visibility === 'private' ? 'Saved as a private note. Change this in Settings.' : null,
      )
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Comment not posted. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label="Movie Circle"
      className={`flex min-h-0 flex-col ${compact ? '' : 'h-full'}`}
    >
      <div className="flex items-center gap-3 px-4 pt-4">
        <h2 className="font-display text-lg font-bold">Movie Circle</h2>
        {data && (
          <span className="text-text-2 inline-flex items-center gap-1.5 text-sm">
            <span aria-hidden="true" className="bg-live size-2 rounded-full" />
            {data.viewers.toLocaleString()} here now
          </span>
        )}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Movie Circle"
            className="ml-auto grid size-11 place-items-center rounded-full hover:bg-white/10"
          >
            ✕
          </button>
        )}
      </div>
      <div role="tablist" aria-label="Circle threads" className="flex gap-1 px-4 pt-2">
        <button
          role="tab"
          aria-selected={thread === 'scene'}
          onClick={() => setThread('scene')}
          className={`min-h-11 rounded-full px-4 text-sm font-semibold ${thread === 'scene' ? 'bg-text text-bg' : 'text-text-2 hover:text-text'}`}
        >
          Up to {formatClock(position)}
        </button>
        <button
          role="tab"
          aria-selected={thread === 'after_credits'}
          onClick={() => finished && setThread('after_credits')}
          aria-disabled={!finished || undefined}
          className={`min-h-11 rounded-full px-4 text-sm font-semibold ${thread === 'after_credits' ? 'bg-text text-bg' : 'text-text-2 hover:text-text'} ${finished ? '' : 'opacity-60'}`}
        >
          After the credits {finished ? '' : '🔒'}
        </button>
      </div>
      {!finished && thread === 'scene' && (
        <p className="text-muted px-4 pt-1 text-xs">
          After the credits opens at 90%.{' '}
          <button
            type="button"
            onClick={() => setFinishedByChoice(true)}
            className="text-text-2 underline"
          >
            I’ve finished
          </button>
        </p>
      )}

      <div className={`min-h-0 overflow-y-auto px-4 py-3 ${compact ? 'max-h-96' : 'flex-1'}`}>
        {loadError ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-sm">The circle did not load.</p>
            <button
              type="button"
              onClick={reload}
              className="bg-accent min-h-11 rounded-full px-4 text-sm font-semibold"
            >
              Retry
            </button>
          </div>
        ) : !data ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="bg-surface-2 h-12 animate-pulse rounded-xl" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="text-text-2 text-sm">
            {thread === 'scene'
              ? 'No comments up to this moment yet. Say something?'
              : 'Be the first to share how it ended for you.'}
          </p>
        ) : (
          <ol aria-label="Comments" className="flex flex-col gap-4">
            {items.map((c) => (
              <CommentItem
                key={c.id}
                c={c}
                onSeek={onSeek}
                seekHref={seekHref}
                onLike={(x) => void like(x)}
                onDelete={(x) => void remove(x)}
                signedIn={signedIn}
              />
            ))}
          </ol>
        )}
        {thread === 'scene' && data && data.hidden_after + laterLive + aheadInWindow > 0 && (
          <p className="text-muted mt-4 text-center text-xs" data-testid="hidden-later">
            {data.hidden_after + laterLive + aheadInWindow} comment
            {data.hidden_after + laterLive + aheadInWindow === 1 ? '' : 's'} later stay hidden
          </p>
        )}
      </div>

      {onReaction && (
        <div
          role="group"
          aria-label="React"
          className="border-border flex justify-between border-t px-3 py-1"
        >
          {REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              disabled={!signedIn}
              onClick={() => react(e)}
              aria-label={`React ${e}`}
              className="grid size-11 place-items-center rounded-full text-xl hover:bg-white/10 disabled:opacity-50"
            >
              {e}
            </button>
          ))}
        </div>
      )}

      {signedIn ? (
        <form onSubmit={post} className="border-border flex flex-col gap-2 border-t p-3">
          <label htmlFor={textId} className="sr-only">
            Comment
          </label>
          <textarea
            id={textId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={400}
            rows={2}
            placeholder={
              thread === 'scene'
                ? `Comment at ${formatClock(position)}…`
                : 'How did it end for you?'
            }
            className="bg-surface-2 border-border min-h-11 resize-none rounded-2xl border px-3 py-2 text-sm"
          />
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={spoiler}
                onChange={(e) => setSpoiler(e.target.checked)}
                className="accent-accent size-5"
              />
              Spoiler
            </label>
            <Link href="/settings#privacy" className="text-muted text-xs underline">
              Who sees my comments?
            </Link>
            <button
              type="submit"
              disabled={busy || !text.trim()}
              className="bg-accent hover:bg-accent-hover ml-auto min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-50"
            >
              Post
            </button>
          </div>
          {message && (
            <p role="status" className="text-text-2 text-xs">
              {message}
            </p>
          )}
        </form>
      ) : (
        <p className="border-border text-text-2 border-t p-4 text-sm">
          <Link href="/login" className="text-text font-semibold underline">
            Sign in
          </Link>{' '}
          to comment and react. Guests can read the circle.
        </p>
      )}
    </section>
  )
}
