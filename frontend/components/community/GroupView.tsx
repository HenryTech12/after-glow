'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { PersonAvatar } from '@/components/social/PersonAvatar'
import { SignInGate } from '@/components/social/SignInGate'
import { Dialog } from '@/components/ui/Dialog'
import { clipsApi } from '@/lib/api/circles'
import { ApiError, isLive } from '@/lib/api/client'
import { communityApi, type NewPost } from '@/lib/api/community'
import { socialApi } from '@/lib/api/social'
import type {
  Clip,
  Group,
  GroupMember,
  GroupPost,
  GroupWatchItem,
  TitleSummary,
} from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { subscribe } from '@/lib/realtime'

import { PostItem } from './GroupPosts'
import { TitleSearch } from './TitleSearch'

type Tab = 'chat' | 'watchlist' | 'members'
type Mode = 'message' | 'title' | 'clip' | 'poll' | 'debate'
// Clips in groups arrive with the clips increment (14): the API takes no clip posts yet, so the
// option is the preview's only.
const MODES: { id: Mode; label: string }[] = [
  { id: 'message', label: 'Message' },
  { id: 'title', label: 'Movie card' },
  ...(isLive('/groups') ? [] : [{ id: 'clip' as const, label: 'Clip' }]),
  { id: 'poll', label: 'Poll' },
  { id: 'debate', label: 'Debate' },
]

function Composer({ groupId, onPosted }: { groupId: string; onPosted: (p: GroupPost) => void }) {
  const textId = useId()
  const [mode, setMode] = useState<Mode>('message')
  const [text, setText] = useState('')
  const [spoiler, setSpoiler] = useState(false)
  const [title, setTitle] = useState<TitleSummary | null>(null)
  const [clips, setClips] = useState<Clip[] | null>(null)
  const [clipId, setClipId] = useState('')
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (mode !== 'clip' || clips) return
    const ac = new AbortController()
    clipsApi
      .mine(ac.signal)
      .then((r) => setClips(r.items))
      .catch(() => !ac.signal.aborted && setClips([]))
    return () => ac.abort()
  }, [mode, clips])

  const body = (): NewPost | string => {
    switch (mode) {
      case 'message':
        return text.trim() ? { kind: 'message', text, spoiler } : 'Write a message.'
      case 'title':
        return title
          ? { kind: 'title', text, title_id: title.id, spoiler }
          : 'Choose a title to share.'
      case 'clip':
        return clipId
          ? { kind: 'clip', text, clip_id: clipId, spoiler }
          : 'Choose one of your clips.'
      case 'poll':
        return { kind: 'poll', question, options: options.filter((o) => o.trim()), spoiler }
      case 'debate':
        return { kind: 'debate', take: text, spoiler }
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const b = body()
    if (typeof b === 'string') {
      setError(b)
      return
    }
    setBusy(true)
    setError(null)
    try {
      onPosted(await communityApi.post(groupId, b))
      setText('')
      setSpoiler(false)
      setTitle(null)
      setClipId('')
      setQuestion('')
      setOptions(['', ''])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Not posted. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="bg-surface flex flex-col gap-3 rounded-3xl p-3 sm:p-4">
      <div role="radiogroup" aria-label="Post type" className="flex gap-1 overflow-x-auto">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            onClick={() => {
              setMode(m.id)
              setError(null)
            }}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${mode === m.id ? 'bg-text text-bg' : 'text-text-2 hover:text-text'}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'title' &&
        (title ? (
          <p className="text-sm">
            Sharing <span className="font-semibold">{title.title}</span>{' '}
            <button type="button" onClick={() => setTitle(null)} className="text-text-2 underline">
              Change
            </button>
          </p>
        ) : (
          <TitleSearch label="Which title?" action="Share" onPick={setTitle} />
        ))}
      {mode === 'clip' && (
        <label className="flex flex-col gap-1 text-sm font-medium">
          Your clip
          {clips && clips.length === 0 ? (
            <span className="text-text-2 font-normal">
              You have no clips yet. Make one from the player with the Clip button.
            </span>
          ) : (
            <select
              value={clipId}
              onChange={(e) => setClipId(e.target.value)}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
            >
              <option value="">Choose a clip</option>
              {clips?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title.title}: {c.caption || 'untitled clip'}
                </option>
              ))}
            </select>
          )}
        </label>
      )}
      {mode === 'poll' ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-sm font-medium">
            Question
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={200}
              className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
            />
          </label>
          {options.map((o, i) => (
            <label key={i} className="flex flex-col gap-1 text-sm font-medium">
              Option {i + 1}
              <input
                value={o}
                onChange={(e) =>
                  setOptions((list) => list.map((x, j) => (j === i ? e.target.value : x)))
                }
                maxLength={80}
                className="bg-surface-2 border-border min-h-11 rounded-xl border px-3 font-normal"
              />
            </label>
          ))}
          {options.length < 6 && (
            <button
              type="button"
              onClick={() => setOptions((l) => [...l, ''])}
              className="text-text-2 self-start text-sm underline"
            >
              Add an option
            </button>
          )}
        </div>
      ) : (
        <>
          <label htmlFor={textId} className="sr-only">
            {mode === 'debate' ? 'Your hot take' : 'Message'}
          </label>
          <textarea
            id={textId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            maxLength={mode === 'debate' ? 280 : 1000}
            placeholder={
              mode === 'debate'
                ? 'Your hot take: people will pick Agree or Disagree'
                : mode === 'message'
                  ? 'Say something to the group'
                  : 'Add a note (optional)'
            }
            className="bg-surface-2 border-border rounded-2xl border px-3 py-2 text-sm"
          />
        </>
      )}
      <div className="flex items-center gap-3">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={spoiler}
            onChange={(e) => setSpoiler(e.target.checked)}
            className="accent-accent size-5"
          />
          Spoiler
        </label>
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="bg-accent hover:bg-accent-hover ml-auto min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-50"
        >
          Post
        </button>
      </div>
    </form>
  )
}

function Chat({ group }: { group: Group }) {
  const [posts, setPosts] = useState<(GroupPost & { folded?: boolean })[] | null>(null)
  const [error, setError] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The channel's newest event when the posts were read: polling picks up after it.
  const lastEvent = useRef<string | undefined>(undefined)
  useEffect(() => {
    const ac = new AbortController()
    communityApi
      .posts(group.id, ac.signal)
      .then((r) => {
        setPosts(r.items)
        lastEvent.current = r.last_event_id || lastEvent.current
        setError(false)
      })
      .catch(() => !ac.signal.aborted && setError(true))
    return () => ac.abort()
  }, [group.id, attempt])
  useEffect(
    () =>
      subscribe(
        `group:${group.id}`,
        (m) => {
          if (m.type === 'changed' || m.type === 'resync') {
            setAttempt((n) => n + 1)
            return
          }
          if (m.type === 'post_removed') {
            setPosts((list) => list && list.filter((p) => p.id !== m.post_id))
            return
          }
          if (m.type !== 'post') return
          setPosts((list) =>
            list && !list.some((p) => p.id === m.post.id)
              ? [...list, { ...m.post, mine: false }]
              : list,
          )
        },
        { poll: (since) => communityApi.events(group.id, since ?? lastEvent.current) },
      ),
    [group.id],
  )
  const replace = (p: GroupPost) =>
    setPosts((list) => list && list.map((x) => (x.id === p.id ? p : x)))
  const canModerate = group.role === 'owner' || group.role === 'admin'
  return (
    <div className="flex flex-col gap-4">
      {error ? (
        <div
          role="alert"
          className="bg-surface flex items-center justify-between gap-4 rounded-2xl p-4"
        >
          <p>The group chat did not load.</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="bg-accent min-h-11 rounded-full px-5 font-semibold"
          >
            Retry
          </button>
        </div>
      ) : !posts ? (
        <div aria-busy="true" className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="bg-surface h-20 animate-pulse rounded-2xl" />
          ))}
        </div>
      ) : posts.length === 0 ? (
        <p className="text-text-2">Nothing here yet. Start the conversation.</p>
      ) : (
        <ol aria-label="Group chat" className="flex flex-col gap-5">
          {posts.map((p) => (
            <PostItem
              key={p.id}
              post={p}
              canModerate={canModerate}
              onChange={replace}
              onRemoved={(id) => setPosts((list) => list && list.filter((x) => x.id !== id))}
              onNote={setNote}
            />
          ))}
        </ol>
      )}
      {note && (
        <p role="status" className="text-text-2 text-sm">
          {note}
        </p>
      )}
      {group.role ? (
        <Composer
          groupId={group.id}
          onPosted={(p) =>
            setPosts((list) =>
              list?.some((x) => x.id === p.id)
                ? list.map((x) => (x.id === p.id ? p : x))
                : [...(list ?? []), p],
            )
          }
        />
      ) : null}
    </div>
  )
}

function Watchlist({ group }: { group: Group }) {
  const [items, setItems] = useState<GroupWatchItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    communityApi
      .watchlist(group.id, ac.signal)
      .then((r) => setItems(r.items))
      .catch(() => !ac.signal.aborted && setError('The watchlist did not load.'))
    return () => ac.abort()
  }, [group.id])
  const set = async (titleId: string, on: boolean) => {
    try {
      setItems((await communityApi.setWatchlist(group.id, titleId, on)).items)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Not saved. Try again.')
    }
  }
  return (
    <div className="flex flex-col gap-4">
      {group.role && (
        <TitleSearch
          label="Add to the group’s list"
          action="Add"
          onPick={(t) => void set(t.id, true)}
        />
      )}
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
      {!items ? (
        <div aria-busy="true" className="bg-surface h-40 animate-pulse rounded-2xl" />
      ) : items.length === 0 ? (
        <p className="text-text-2">
          The group’s list is empty. Add what you want to watch together.
        </p>
      ) : (
        <ul aria-label="Group watchlist" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {items.map((w) => (
            <li key={w.title.id} className="flex flex-col gap-2">
              <Link
                href={`/title/${w.title.slug}`}
                className="overflow-hidden rounded-xl"
                aria-label={w.title.title}
              >
                <ArtImage
                  seed={artSeed(w.title)}
                  aspect="poster"
                  sizes="(min-width: 640px) 25vw, 50vw"
                  decorative
                  className="h-auto w-full"
                />
              </Link>
              <p className="text-sm font-semibold">{w.title.title}</p>
              <p className="text-muted text-xs">Added by {w.added_by}</p>
              <div className="flex flex-wrap gap-1">
                <Link
                  href={`/parties?start=${encodeURIComponent(w.title.slug)}`}
                  className="border-border inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium hover:bg-white/10"
                >
                  Watch together
                </Link>
                {group.role && (
                  <button
                    type="button"
                    onClick={() => void set(w.title.id, false)}
                    aria-label={`Remove ${w.title.title}`}
                    className="min-h-11 rounded-full px-3 text-xs hover:bg-white/10"
                  >
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Members({ group }: { group: Group }) {
  const [members, setMembers] = useState<GroupMember[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const ac = new AbortController()
    communityApi
      .members(group.id, ac.signal)
      .then((r) => setMembers(r.items))
      .catch(() => !ac.signal.aborted && setError('Members did not load.'))
    return () => ac.abort()
  }, [group.id])
  const act = async (fn: () => Promise<{ items: GroupMember[] }>) => {
    try {
      setMembers((await fn()).items)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work.')
    }
  }
  const staff = group.role === 'owner' || group.role === 'admin'
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-accent-text text-sm">
          {error}
        </p>
      )}
      {!members ? (
        <div aria-busy="true" className="bg-surface h-40 animate-pulse rounded-2xl" />
      ) : (
        <ul aria-label="Members" className="flex flex-col gap-2">
          {members.map((m) => (
            <li key={m.id} className="bg-surface flex flex-wrap items-center gap-3 rounded-2xl p-3">
              <PersonAvatar person={m} size="sm" />
              <span className="flex-1 font-semibold">
                {m.you ? 'You' : m.name}{' '}
                <span className="text-muted text-xs font-normal capitalize">{m.role}</span>
              </span>
              {group.role === 'owner' && !m.you && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      void act(() =>
                        communityApi.setRole(
                          group.id,
                          m.id,
                          m.role === 'admin' ? 'member' : 'admin',
                        ),
                      )
                    }
                    className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
                  >
                    {m.role === 'admin' ? 'Make member' : 'Make admin'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void act(() => communityApi.setRole(group.id, m.id, 'owner'))}
                    className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
                  >
                    Make owner
                  </button>
                </>
              )}
              {staff &&
                !m.you &&
                m.role !== 'owner' &&
                (group.role === 'owner' || m.role === 'member') && (
                  <button
                    type="button"
                    onClick={() => void act(() => communityApi.removeMember(group.id, m.id))}
                    aria-label={`Remove ${m.name}`}
                    className="min-h-11 rounded-full px-3 text-sm hover:bg-white/10"
                  >
                    Remove
                  </button>
                )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function GroupParty({
  group,
  open,
  onClose,
}: {
  group: Group
  open: boolean
  onClose: () => void
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const start = async (t: TitleSummary) => {
    setError(null)
    try {
      const p = await socialApi.createParty({
        title_id: t.id,
        starts_at: null,
        group_id: group.id,
      })
      router.push(`/parties/${p.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The party was not created. Try again.')
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Watch party for the group"
      description="Everyone in the group gets an invite. They join by accepting it or with the code."
    >
      <div className="flex flex-col gap-3">
        <TitleSearch label="What are you watching?" action="Start" onPick={(t) => void start(t)} />
        {error && (
          <p role="alert" className="text-accent-text text-sm">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}

/** A group (spec 8.10): chat with movie cards, clips, polls and debates; a shared list; members. */
export function GroupView({ id }: { id: string }) {
  const router = useRouter()
  const [group, setGroup] = useState<Group | null>(null)
  const [missing, setMissing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tab, setTab] = useState<Tab>('chat')
  const [note, setNote] = useState<string | null>(null)
  const [partyOpen, setPartyOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    communityApi
      .group(id, ac.signal)
      .then((g) => {
        setGroup(g)
        setFailed(false)
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return
        if (err instanceof ApiError && err.status === 404) setMissing(true)
        else setFailed(true)
      })
    return () => ac.abort()
  }, [id, attempt])

  const run = async (fn: () => Promise<Group | void>, done?: string) => {
    setNote(null)
    try {
      const g = await fn()
      if (g) setGroup(g)
      if (done) setNote(done)
    } catch (err) {
      setNote(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    }
  }
  const copyInvite = async () => {
    if (!group?.invite_path) return
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${group.invite_path}`)
      setNote('Invite link copied')
    } catch {
      setNote('Could not copy the link')
    }
  }

  let content: React.ReactNode
  if (missing) {
    content = (
      <div className="flex flex-col items-start gap-3 pt-10">
        <h1 className="font-display text-2xl font-bold">This group isn’t here</h1>
        <p className="text-text-2">
          It may be private, or it no longer exists. Private groups open with an invite link.
        </p>
        <Link
          href="/community"
          className="bg-accent inline-flex min-h-11 items-center rounded-full px-5 font-semibold"
        >
          Back to Community
        </Link>
      </div>
    )
  } else if (failed) {
    content = (
      <div
        role="alert"
        className="bg-surface mt-6 flex items-center justify-between gap-4 rounded-2xl p-4"
      >
        <p>The group did not load.</p>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="bg-accent min-h-11 rounded-full px-5 font-semibold"
        >
          Retry
        </button>
      </div>
    )
  } else if (!group) {
    content = <div aria-busy="true" className="bg-surface mt-6 h-48 animate-pulse rounded-3xl" />
  } else {
    const staff = group.role === 'owner' || group.role === 'admin'
    content = (
      <>
        <header className="flex flex-col gap-4 pt-6 sm:flex-row sm:items-end">
          <div className="w-24 shrink-0 overflow-hidden rounded-2xl">
            <ArtImage
              seed={artSeed(group.cover)}
              aspect="poster"
              sizes="96px"
              decorative
              className="h-auto w-full"
            />
          </div>
          <div className="flex-1">
            <p className="text-muted text-sm capitalize">
              {group.visibility} group · {group.members_count} members
            </p>
            <h1 className="font-display text-3xl font-extrabold">{group.name}</h1>
            <p className="text-text-2">{group.description}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {group.role ? (
              <>
                <button
                  type="button"
                  onClick={() => setPartyOpen(true)}
                  className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold"
                >
                  Watch party for the group
                </button>
                {group.role !== 'owner' && (
                  <button
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        await communityApi.leave(group.id)
                        router.push('/community')
                      })
                    }
                    className="border-border min-h-11 rounded-full border px-4 text-sm hover:bg-white/10"
                  >
                    Leave group
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => void run(() => communityApi.join(group.id), 'You joined the group')}
                className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold"
              >
                Join group
              </button>
            )}
          </div>
        </header>
        {staff && group.invite_path && (
          <section
            aria-label="Invite link"
            className="bg-surface flex flex-wrap items-center gap-2 rounded-2xl p-3"
          >
            <p className="text-text-2 flex-1 text-sm">
              {group.visibility === 'private'
                ? 'Private: people join with this invite link.'
                : 'Share this link to bring people in.'}
            </p>
            <button
              type="button"
              onClick={() => void copyInvite()}
              className="border-border min-h-11 rounded-full border px-4 text-sm hover:bg-white/10"
            >
              Copy invite link
            </button>
            <button
              type="button"
              onClick={() =>
                void run(
                  () => communityApi.regenerateInvite(group.id),
                  'New link made; the old one stopped working',
                )
              }
              className="min-h-11 rounded-full px-4 text-sm hover:bg-white/10"
            >
              New link
            </button>
          </section>
        )}
        {note && (
          <p role="status" className="text-text-2 text-sm">
            {note}
          </p>
        )}
        <div role="tablist" aria-label="Group" className="flex gap-1">
          {(
            [
              ['chat', 'Chat'],
              ['watchlist', 'Watchlist'],
              ['members', 'Members'],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              role="tab"
              id={`gtab-${t}`}
              aria-selected={tab === t}
              aria-controls="group-panel"
              onClick={() => setTab(t)}
              className={`min-h-11 rounded-full px-4 text-sm font-semibold ${tab === t ? 'bg-text text-bg' : 'text-text-2 hover:text-text'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="group-panel" aria-labelledby={`gtab-${tab}`}>
          {tab === 'chat' ? (
            <Chat group={group} />
          ) : tab === 'watchlist' ? (
            <Watchlist group={group} />
          ) : (
            <Members group={group} />
          )}
        </div>
        <GroupParty group={group} open={partyOpen} onClose={() => setPartyOpen(false)} />
      </>
    )
  }
  return (
    <div className="page-gutter mx-auto flex max-w-4xl flex-col gap-5 pt-(--nav-height) pb-16">
      <SignInGate
        next={`/groups/${id}`}
        title="Groups are for accounts"
        description="Create a free account or sign in to read and join groups."
      >
        {content}
      </SignInGate>
    </div>
  )
}

/** The invite link's page: joins the private group, then opens it. */
export function GroupInvite({ invite }: { invite: string }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [groupId, token] = invite.split('.')
  return (
    <div className="page-gutter mx-auto flex max-w-xl flex-col gap-4 pt-(--nav-height) pb-16">
      <SignInGate
        next={`/groups/join/${invite}`}
        title="You’re invited to a group"
        description="Create a free account or sign in to join."
      >
        <section className="bg-surface mt-6 flex flex-col items-start gap-4 rounded-3xl p-6">
          <h1 className="font-display text-2xl font-bold">You’re invited to a group</h1>
          <button
            type="button"
            onClick={async () => {
              try {
                const g = await communityApi.join(groupId ?? '', token ?? null)
                router.replace(`/groups/${g.id}`)
              } catch (err) {
                setError(err instanceof ApiError ? err.message : 'Could not join. Try again.')
              }
            }}
            className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold"
          >
            Join group
          </button>
          {error && (
            <p role="alert" className="text-accent-text text-sm">
              {error}
            </p>
          )}
        </section>
      </SignInGate>
    </div>
  )
}
