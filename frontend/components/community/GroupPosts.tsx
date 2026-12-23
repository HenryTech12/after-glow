'use client'

import Link from 'next/link'
import { useEffect, useId, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import type { DebateReply, DebateSide, GroupPost, ReportReason } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { formatClock } from '@/lib/player/time'

const REASONS: { id: ReportReason; label: string }[] = [
  { id: 'spoiler', label: 'Unmarked spoiler' },
  { id: 'harassment', label: 'Harassment' },
  { id: 'hate', label: 'Hate' },
  { id: 'spam', label: 'Spam' },
  { id: 'other', label: 'Something else' },
]

export function Spoiler({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false)
  if (shown) return <>{children}</>
  return (
    <button
      type="button"
      onClick={() => setShown(true)}
      className="bg-surface-2 text-text-2 min-h-11 rounded-xl px-4 text-sm"
    >
      Spoiler · Tap to reveal
    </button>
  )
}

function PollView({
  post,
  onChange,
}: {
  post: Extract<GroupPost, { kind: 'poll' }>
  onChange: (p: GroupPost) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const { poll } = post
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 font-semibold">{poll.question}</legend>
      {poll.options.map((o) => {
        const share = poll.total ? Math.round((o.votes / poll.total) * 100) : 0
        const mine = poll.my_vote === o.id
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={mine}
            onClick={async () => {
              try {
                onChange(await communityApi.vote(post.group_id, post.id, o.id))
              } catch (err) {
                setError(err instanceof ApiError ? err.message : 'Vote not counted. Try again.')
              }
            }}
            className={`relative min-h-11 overflow-hidden rounded-xl border px-3 text-left text-sm ${mine ? 'border-accent' : 'border-border'}`}
          >
            {poll.my_vote && (
              <span
                aria-hidden="true"
                className="bg-accent/25 absolute inset-y-0 left-0"
                style={{ width: `${share}%` }}
              />
            )}
            <span className="relative flex justify-between gap-2">
              <span>{o.label}</span>
              {poll.my_vote && <span className="tabular-nums">{share}%</span>}
            </span>
          </button>
        )
      })}
      <p className="text-muted text-xs">
        {poll.total} vote{poll.total === 1 ? '' : 's'}
        {poll.my_vote ? '' : ' · vote to see results'}
      </p>
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
    </fieldset>
  )
}

function DebateView({
  post,
  onChange,
}: {
  post: Extract<GroupPost, { kind: 'debate' }>
  onChange: (p: GroupPost) => void
}) {
  const { debate } = post
  const total = debate.agree + debate.disagree
  const agreeShare = total ? Math.round((debate.agree / total) * 100) : 50
  const [open, setOpen] = useState(false)
  const [replies, setReplies] = useState<DebateReply[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    communityApi
      .replies(post.group_id, post.id, ac.signal)
      .then((r) => setReplies(r.items))
      .catch(() => !ac.signal.aborted && setError('Replies did not load.'))
    return () => ac.abort()
  }, [open, post.group_id, post.id])
  const vote = async (side: DebateSide) => {
    try {
      onChange(await communityApi.side(post.group_id, post.id, side))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vote not counted. Try again.')
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-gold-text text-xs font-semibold tracking-wide uppercase">Debate</p>
      <p className="font-display text-lg font-semibold">{debate.take}</p>
      <div
        role="img"
        aria-label={`${debate.agree} agree, ${debate.disagree} disagree`}
        className="flex h-3 overflow-hidden rounded-full"
      >
        <span className="bg-accent" style={{ width: `${agreeShare}%` }} />
        <span className="bg-gold flex-1" />
      </div>
      <div className="flex gap-2">
        {(['agree', 'disagree'] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-pressed={debate.my_side === side}
            onClick={() => void vote(side)}
            className={`min-h-11 flex-1 rounded-full border text-sm font-semibold ${
              side === 'agree' ? 'border-accent' : 'border-gold'
            } ${debate.my_side === side ? (side === 'agree' ? 'bg-accent' : 'bg-gold text-bg') : ''}`}
          >
            {side === 'agree' ? `Agree · ${debate.agree}` : `Disagree · ${debate.disagree}`}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="text-text-2 self-start text-sm underline"
      >
        {open ? 'Hide replies' : `Replies (${debate.replies.agree + debate.replies.disagree})`}
      </button>
      {open && (
        <div className="grid gap-3 sm:grid-cols-2">
          {(['agree', 'disagree'] as const).map((side) => (
            <DebateSideColumn
              key={side}
              side={side}
              replies={replies?.filter((r) => r.side === side) ?? null}
              onReply={async (text) => {
                const r = await communityApi.reply(post.group_id, post.id, side, text)
                setReplies((list) => [...(list ?? []), r])
              }}
            />
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
    </div>
  )
}

function DebateSideColumn({
  side,
  replies,
  onReply,
}: {
  side: DebateSide
  replies: DebateReply[] | null
  onReply: (text: string) => Promise<void>
}) {
  const id = useId()
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const label = side === 'agree' ? 'Agree' : 'Disagree'
  return (
    <section
      aria-label={`${label} replies`}
      className={`flex flex-col gap-2 rounded-2xl border p-3 ${side === 'agree' ? 'border-accent/50' : 'border-gold/50'}`}
    >
      <h4
        className={`text-sm font-semibold ${side === 'agree' ? 'text-accent-text' : 'text-gold-text'}`}
      >
        {label}
      </h4>
      {!replies ? (
        <div aria-busy="true" className="bg-surface-2 h-10 animate-pulse rounded-xl" />
      ) : replies.length ? (
        <ul className="flex flex-col gap-2">
          {replies.map((r) => (
            <li key={r.id} className="text-sm">
              <span className="font-semibold">{r.author.name}</span> {r.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted text-sm">No replies on this side yet.</p>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!text.trim()) return
          try {
            await onReply(text.trim())
            setText('')
            setError(null)
          } catch (err) {
            setError(err instanceof ApiError ? err.message : 'Reply not posted.')
          }
        }}
        className="flex gap-2"
      >
        <label htmlFor={id} className="sr-only">
          Reply on the {label} side
        </label>
        <input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={500}
          placeholder={`Reply as ${label}`}
          className="bg-surface-2 border-border min-h-11 min-w-0 flex-1 rounded-full border px-3 text-sm"
        />
        <button
          type="submit"
          className="min-h-11 rounded-full px-3 text-sm font-semibold hover:bg-white/10"
        >
          Reply
        </button>
      </form>
      {error && (
        <p role="alert" className="text-accent-text text-xs">
          {error}
        </p>
      )}
    </section>
  )
}

function ReportMenu({ postId, onDone }: { postId: string; onDone: (msg: string) => void }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-text-2 hover:text-text min-h-9 text-xs"
      >
        Report
      </button>
    )
  }
  return (
    <div role="group" aria-label="Report reason" className="flex flex-wrap gap-1">
      {REASONS.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={async () => {
            try {
              await communityApi.report({ kind: 'post', id: postId }, r.id)
              onDone('Thanks. Our moderators will take a look.')
            } catch (err) {
              onDone(err instanceof ApiError ? err.message : 'Report not sent. Try again.')
            }
            setOpen(false)
          }}
          className="border-border min-h-9 rounded-full border px-3 text-xs hover:bg-white/10"
        >
          {r.label}
        </button>
      ))}
      <button type="button" onClick={() => setOpen(false)} className="min-h-9 px-2 text-xs">
        Cancel
      </button>
    </div>
  )
}

export function PostItem({
  post,
  canModerate,
  onChange,
  onRemoved,
  onNote,
}: {
  post: GroupPost & { folded?: boolean }
  canModerate: boolean
  onChange: (p: GroupPost) => void
  onRemoved: (id: string) => void
  onNote: (msg: string) => void
}) {
  const [unfolded, setUnfolded] = useState(false)
  if (post.folded && !unfolded) {
    return (
      <li className="text-muted text-sm">
        A post from someone you muted.{' '}
        <button type="button" onClick={() => setUnfolded(true)} className="underline">
          Show
        </button>
      </li>
    )
  }
  const body = (
    <div className="flex flex-col gap-2">
      {post.text && <p className="break-words whitespace-pre-wrap">{post.text}</p>}
      {post.kind === 'title' && (
        <div className="bg-surface-2 flex gap-3 rounded-2xl p-3">
          <Link
            href={`/title/${post.title.slug}`}
            aria-label={post.title.title}
            className="w-20 shrink-0 overflow-hidden rounded-xl"
          >
            <ArtImage
              seed={artSeed(post.title)}
              aspect="poster"
              sizes="80px"
              decorative
              className="h-auto w-full"
            />
          </Link>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-semibold">{post.title.title}</p>
            <p className="text-text-2 text-sm">
              {post.title.year} · {post.title.runtime_min} min · ★ {post.title.rating.toFixed(1)}
            </p>
            <div className="mt-auto flex flex-wrap gap-2">
              <Link
                href={`/watch/${post.title.slug}`}
                className="bg-accent inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
              >
                Watch
              </Link>
              <Link
                href={`/parties?start=${encodeURIComponent(post.title.slug)}`}
                className="border-border inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium hover:bg-white/10"
              >
                Watch together
              </Link>
            </div>
          </div>
        </div>
      )}
      {post.kind === 'clip' && (
        <Link
          href={post.clip.share_path}
          className="bg-surface-2 flex items-center gap-3 rounded-2xl p-3 hover:bg-white/10"
        >
          <div className="w-12 shrink-0 overflow-hidden rounded-lg">
            <ArtImage
              seed={artSeed(post.clip.title)}
              aspect="poster"
              sizes="48px"
              decorative
              className="h-auto w-full"
            />
          </div>
          <div>
            <p className="font-semibold">Clip · {post.clip.title.title}</p>
            <p className="text-text-2 text-sm">
              {post.clip.caption || 'A moment'} · {formatClock(post.clip.start_sec)}–
              {formatClock(post.clip.end_sec)}
            </p>
          </div>
        </Link>
      )}
      {post.kind === 'poll' && <PollView post={post} onChange={onChange} />}
      {post.kind === 'debate' && <DebateView post={post} onChange={onChange} />}
    </div>
  )
  return (
    <li className="flex gap-3" aria-label={`Post by ${post.mine ? 'you' : post.author.name}`}>
      <PersonAvatar person={post.author} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          <span className="font-semibold">{post.mine ? 'You' : post.author.name}</span>{' '}
          <span className="text-muted text-xs">
            {new Date(post.created_at).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </span>
        </p>
        <div className="mt-1">{post.spoiler ? <Spoiler>{body}</Spoiler> : body}</div>
        <div className="mt-1 flex items-center gap-3">
          {!post.mine && <ReportMenu postId={post.id} onDone={onNote} />}
          {(post.mine || canModerate) && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await communityApi.deletePost(post.group_id, post.id)
                  onRemoved(post.id)
                } catch (err) {
                  onNote(err instanceof ApiError ? err.message : 'Not removed. Try again.')
                }
              }}
              className="text-text-2 hover:text-text min-h-9 text-xs"
            >
              {post.mine ? 'Delete' : 'Remove'}
            </button>
          )}
        </div>
      </div>
    </li>
  )
}
