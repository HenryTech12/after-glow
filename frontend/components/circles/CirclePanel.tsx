'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { circlesApi } from '@/lib/api/circles'
import type {
  CircleComment,
  CircleThread,
  CircleWindow,
  RealtimeMessage,
  CircleReportReason,
} from '@/lib/api/types'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { formatClock } from '@/lib/player/time'
import { position as sendPosition, subscribe } from '@/lib/realtime'
import { useSession } from '@/lib/session'

/** Refetch when the viewer has moved on this many seconds. */
const STEP_SEC = 5
const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const
/** Floating reactions shown per burst, however many came in. */
const MAX_FLOAT = 6
const REPORT_REASONS: { value: CircleReportReason; label: string }[] = [
  { value: 'spoiler', label: 'Unmarked spoiler' },
  { value: 'abuse', label: 'Abuse or hate' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Something else' },
]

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
  onReport,
  onBlock,
  signedIn,
}: {
  c: CircleComment
  onSeek?: (t: number) => void
  seekHref?: (t: number) => string
  onLike: (c: CircleComment) => void
  onDelete: (c: CircleComment) => void
  onReport: (c: CircleComment, reason: CircleReportReason) => void
  onBlock: (c: CircleComment) => void
  signedIn: boolean
}) {
  const [revealed, setRevealed] = useState(false)
  const [menu, setMenu] = useState(false)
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
          {signedIn && !c.mine && (
            <button
              type="button"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
              className="text-text-2 hover:text-text min-h-8 text-xs"
            >
              Report or block
            </button>
          )}
        </div>
        {menu && (
          <div role="group" aria-label="Report or block" className="mt-1 flex flex-wrap gap-2">
            {REPORT_REASONS.map((r) => (
              <button
                key={r.value}
                type="button"
                onClick={() => {
                  setMenu(false)
                  onReport(c, r.value)
                }}
                className="bg-surface-2 min-h-9 rounded-full px-3 text-xs"
              >
                {r.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setMenu(false)
                onBlock(c)
              }}
              className="border-border min-h-9 rounded-full border px-3 text-xs"
            >
              Block {c.author?.name ?? 'this person'}
            </button>
          </div>
        )}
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
  const [showAll, setShowAll] = useState(false)
  const nearEnd = finishedByChoice || (duration > 0 && position >= duration * 0.9)
  const [data, setData] = useState<CircleWindow | null>(null)
  // Finished here, or on any device as the server knows it.
  const finished = nearEnd || !!data?.finished
  const all = showAll && finished && thread === 'scene'
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(() => new Set())
  const { saver } = useMotionPolicy()
  const positionRef = useRef(position)
  positionRef.current = position
  const [live, setLive] = useState<CircleComment[]>([])
  const [text, setText] = useState('')
  const [spoiler, setSpoiler] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const pending = useRef<Record<string, number>>({})
  const step = Math.floor(position / STEP_SEC)
  // While showing everything, moving on does not reload the window.
  const windowStep = all ? 0 : step

  useEffect(() => {
    const ac = new AbortController()
    circlesApi
      .window(
        titleId,
        {
          // One step ahead, filtered below to the exact moment, so comments appear on time.
          to: thread === 'after_credits' ? duration : (windowStep + 1) * STEP_SEC,
          // While showing everything, no re-fetch as the viewer moves on.
          from: all ? 0 : undefined,
          thread,
          episode_id: episodeId,
          all,
          finished: nearEnd,
        },
        ac.signal,
      )
      .then((w) => {
        setData(w)
        setLoadError(null)
        setLive([])
        onViewers?.(w.viewers)
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return
        setLoadError(
          err instanceof ApiError && (err.code === 'CIRCLES_OFF' || err.code === 'CIRCLE_LOCKED')
            ? err.message
            : 'The circle did not load.',
        )
      })
    return () => ac.abort()
    // `all` fixes the window: moving on does not reload it.
  }, [titleId, episodeId, thread, windowStep, all, nearEnd, tick, duration, onViewers])

  // Live comments, removals, reaction bursts and the viewer count while the circle is open.
  // The channel starts after the window's last event, so nothing in between is lost.
  const since = data?.last_event_id
  const ready = data !== null
  useEffect(() => {
    if (!ready) return
    const channel = `circle:${titleId}`
    return subscribe(
      channel,
      (m: RealtimeMessage) => {
        if (m.type === 'comment') {
          const c = m.comment
          setLive((list) => (list.some((x) => x.id === c.id) ? list : [...list, c]))
        } else if (m.type === 'removed') {
          setHidden((h) => new Set(h).add(m.comment_id))
        } else if (m.type === 'reactions') {
          const counts = m.counts
          let shown = 0
          for (const [emoji, n] of Object.entries(counts)) {
            for (let i = 0; i < n && shown < MAX_FLOAT; i++, shown++) onReaction?.(emoji)
          }
          setData(
            (d) =>
              d && {
                ...d,
                reactions: d.reactions.map((r) => ({
                  ...r,
                  count: r.count + (counts[r.emoji] ?? 0),
                })),
              },
          )
        } else if (m.type === 'reaction') {
          onReaction?.(m.emoji)
        } else if (m.type === 'presence' && m.viewers !== undefined) {
          const viewers = m.viewers
          setData((d) => d && { ...d, viewers })
          onViewers?.(viewers)
        } else if (m.type === 'resync') {
          setTick((n) => n + 1)
        }
      },
      {
        since,
        at: () => positionRef.current,
        low: saver,
        poll: (after, at) => circlesApi.events(titleId, after, at),
      },
    )
    // A new window (moving on, another thread) does not need a new subscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleId, ready, saver, onReaction, onViewers])

  // The server sends no comment further on than the viewer is.
  useEffect(() => sendPosition(`circle:${titleId}`, step * STEP_SEC), [titleId, step])

  // Reactions are sent in batches, at most every 2 seconds, at the moment they were made.
  useEffect(() => {
    const id = setInterval(() => {
      const counts = pending.current
      if (!Object.keys(counts).length) return
      pending.current = {}
      circlesApi
        .react(titleId, { counts, at_sec: positionRef.current, episode_id: episodeId })
        .catch(() => undefined)
    }, 2000)
    return () => clearInterval(id)
  }, [titleId, episodeId])

  const react = (emoji: string) => {
    pending.current[emoji] = (pending.current[emoji] ?? 0) + 1
    onReaction?.(emoji)
  }

  const reload = useCallback(() => setTick((n) => n + 1), [])

  const seen = new Set(data?.items.map((c) => c.id))
  const reached = (c: CircleComment) =>
    all || thread === 'after_credits' || c.movie_time_sec <= position
  const kept = (data?.items ?? []).filter((c) => !hidden.has(c.id))
  const fresh = live.filter((c) => !seen.has(c.id) && !hidden.has(c.id) && c.thread === thread)
  const aheadInWindow = kept.filter((c) => !reached(c)).length
  const items = [...kept.filter(reached), ...fresh.filter(reached)].sort(
    (a, b) => a.movie_time_sec - b.movie_time_sec,
  )
  const laterLive = fresh.filter((c) => !reached(c)).length

  const like = async (c: CircleComment) => {
    try {
      const r = await circlesApi.like(c.id, !c.liked)
      setData((d) => d && { ...d, items: d.items.map((x) => (x.id === c.id ? { ...x, ...r } : x)) })
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not like that.')
    }
  }
  const report = async (c: CircleComment, reason: CircleReportReason) => {
    try {
      await circlesApi.report(c.id, reason)
      setMessage('Thanks. A moderator will look at it.')
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not send that report.')
    }
  }
  const block = async (c: CircleComment) => {
    try {
      const b = await circlesApi.blockAuthor(c.id)
      setMessage(`${b.name} is blocked. Unblock in Settings.`)
      reload()
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not block them.')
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
      {finished && thread === 'scene' && (
        <label className="text-text-2 flex min-h-11 items-center gap-2 px-4 text-sm">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
            className="accent-accent size-5"
          />
          Show all comments, from start to end
        </label>
      )}

      <div className={`min-h-0 overflow-y-auto px-4 py-3 ${compact ? 'max-h-96' : 'flex-1'}`}>
        {loadError ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-sm">{loadError}</p>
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
                onReport={(x, r) => void report(x, r)}
                onBlock={(x) => void block(x)}
                signedIn={signedIn}
              />
            ))}
          </ol>
        )}
        {thread === 'scene' &&
          !all &&
          data &&
          data.hidden_after + laterLive + aheadInWindow > 0 && (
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
