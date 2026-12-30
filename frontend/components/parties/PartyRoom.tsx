'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { Player } from '@/components/player/Player'
import { PlayerIcon } from '@/components/player/PlayerIcon'
import { AvatarStack, PersonAvatar } from '@/components/social/PersonAvatar'
import { SignInGate } from '@/components/social/SignInGate'
import { ApiError, api } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type {
  Party,
  PartyMessage,
  PartyPlayback,
  PlaybackSession,
  Person,
  RealtimeMessage,
} from '@/lib/api/types'
import { artSeed, titleHref } from '@/lib/catalogue'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { readClock } from '@/lib/party/clock'
import { countdown, partyWhen } from '@/lib/party/format'
import {
  type ClockSample,
  bestOffset,
  clockOffset,
  correction,
  expectedPosition,
} from '@/lib/party/sync'
import { FEATURES } from '@/lib/features'
import { subscribe } from '@/lib/realtime'
import { useSession } from '@/lib/session'

import type { TileLayout } from './call/CallLayer'
import { PartyChat } from './PartyChat'

// Premiere seats (D-112): only when the room's title needs a ticket.
const PartySeats = lazy(() => import('@/components/billing/PartySeats'))
// Food ordering (P5, D-133): each member orders on their own Chowdeck account; sync goes on.
const FoodLauncher = lazy(() => import('@/components/food/FoodLauncher'))

// The call layer is its own chunk, loaded only in a live room (and LiveKit only on joining).
const CallLayer = dynamic(() => import('./call/CallLayer'), { ssr: false })
const CallTiles = dynamic(() => import('./call/CallLayer').then((m) => m.CallTiles), {
  ssr: false,
})

const REACTIONS = ['🔥', '😂', '😭', '😱', '❤️', '👏'] as const
const SYNC_CHECK_MS = 1000
/** How often the clock is read over the socket, and how many readings are kept. */
const CLOCK_EVERY_MS = 15_000
const CLOCK_SAMPLES = 8
/** Events the room causes itself are not sent back as the viewer's own actions. */
const SELF_EVENT_MS = 400

type Load =
  | { state: 'loading' }
  | { state: 'error'; code: string; message: string }
  | { state: 'ready'; party: Party; offset: number }

function usePartyData(id: string) {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const ac = new AbortController()
    socialApi
      .party(id, ac.signal)
      .then((party) =>
        setLoad({ state: 'ready', party, offset: clockOffset(party.server_time, Date.now()) }),
      )
      .catch((err: unknown) => {
        if (ac.signal.aborted) return
        setLoad(
          err instanceof ApiError
            ? { state: 'error', code: err.code, message: err.message }
            : { state: 'error', code: 'NETWORK', message: 'We could not reach the party.' },
        )
      })
    return () => ac.abort()
  }, [id, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  const set = useCallback(
    (party: Party) =>
      setLoad({ state: 'ready', party, offset: clockOffset(party.server_time, Date.now()) }),
    [],
  )
  return { load, reload, set }
}

/** Rising reactions over the video: decorative, the counts are announced by the bar. */
function FloatingReactions({ items }: { items: { id: number; emoji: string; left: number }[] }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {items.map((r) => (
        <span
          key={r.id}
          className="party-float absolute bottom-24 text-3xl"
          style={{ left: `${r.left}%` }}
        >
          {r.emoji}
        </span>
      ))}
    </div>
  )
}

function Lobby({
  party,
  me,
  onChange,
}: {
  party: Party
  me: Person
  onChange: (p: Party | null) => void
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [])
  // The lobby turns into the room when the party starts.
  const startsIn = Date.parse(party.starts_at) - now
  useEffect(() => {
    if (party.status !== 'scheduled') return
    const t = setTimeout(() => onChange(null), Math.max(1000, startsIn + 500))
    return () => clearTimeout(t)
  }, [party.status, startsIn, onChange])

  const run = async (fn: () => Promise<Party | void>, after?: () => void) => {
    setBusy(true)
    setError(null)
    try {
      const p = await fn()
      if (p) onChange(p)
      after?.()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const people = [party.host, ...party.members]

  return (
    <div className="page-gutter mx-auto flex min-h-dvh max-w-3xl flex-col justify-center gap-6 py-10">
      <Link
        href="/parties"
        className="text-text-2 hover:text-text inline-flex min-h-11 items-center gap-2 self-start text-sm"
      >
        <PlayerIcon name="back" className="size-5" />
        Watch parties
      </Link>
      <div className="bg-surface flex flex-col gap-5 overflow-hidden rounded-3xl p-5 sm:flex-row sm:p-6">
        <div className="w-36 shrink-0 overflow-hidden rounded-2xl">
          <ArtImage
            seed={artSeed(party.title)}
            aspect="poster"
            sizes="144px"
            decorative
            className="h-auto w-full"
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <p className="text-muted text-xs font-semibold tracking-[0.14em] uppercase">
            {party.status === 'ended'
              ? 'Party ended'
              : party.status === 'cancelled'
                ? 'Party cancelled'
                : party.status === 'live'
                  ? 'Live now'
                  : countdown(party.starts_at, now)}
          </p>
          <h1 className="font-display text-3xl font-extrabold">{party.title.title}</h1>
          <p className="text-text-2 flex items-center gap-2">
            <PersonAvatar person={party.host} size="xs" />
            {party.role === 'host' ? 'You’re hosting' : `Hosted by ${party.host.name}`} ·{' '}
            {partyWhen(party.starts_at, now)}
          </p>
          <AvatarStack people={people} label={`${people.length} in the party`} />
          {!party.eligible && <p className="text-gold-text text-sm">{party.ineligible_reason}</p>}

          {party.role === 'invited' && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !party.eligible}
                onClick={() => void run(() => socialApi.accept(party.id))}
                className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold disabled:opacity-50"
              >
                Accept invite
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => socialApi.decline(party.id),
                    () => router.push('/parties'),
                  )
                }
                className="border-border min-h-12 rounded-full border px-5 font-semibold"
              >
                Decline
              </button>
            </div>
          )}
          {party.role === 'pending' && (
            <p role="status" className="text-text-2">
              Waiting for {party.host.name} to let you in. This page updates by itself.
            </p>
          )}
          {party.role === 'host' && party.status === 'scheduled' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  socialApi.updateParty(party.id, { starts_at: new Date().toISOString() }),
                )
              }
              className="bg-accent hover:bg-accent-hover min-h-12 self-start rounded-full px-6 font-semibold"
            >
              Start now
            </button>
          )}
          {party.role === 'member' && party.status === 'scheduled' && (
            <p className="text-text-2">
              You’re in. The room opens at the start time
              {party.reminder ? ', and we’ll remind you 10 minutes before.' : '.'}
            </p>
          )}
          {party.status === 'ended' && party.recap && (
            <div className="text-text-2 text-sm">
              <p>
                {party.recap.attendees.length} watched together ·{' '}
                {party.recap.top_reactions.map((r) => `${r.emoji} ${r.count}`).join('  ')}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const p = await socialApi.watchAgain(party.id)
                    router.push(`/parties/${p.id}`)
                  })
                }
                className="bg-surface-2 text-text mt-3 min-h-11 rounded-full px-5 font-semibold"
              >
                Watch again together
              </button>
            </div>
          )}
          {party.status === 'cancelled' && (
            <Link
              href={titleHref(party.title)}
              className="text-accent-text font-semibold underline"
            >
              Watch {party.title.title} on your own
            </Link>
          )}
          {error && (
            <p role="alert" className="text-accent-text text-sm">
              {error}
            </p>
          )}
          <p className="text-muted text-xs">Signed in as {me.name}.</p>
        </div>
      </div>
    </div>
  )
}

function Room({ party: initial, offset, me }: { party: Party; offset: number; me: Person }) {
  const router = useRouter()
  const [party, setParty] = useState(initial)
  const [session, setSession] = useState<{ session: PlaybackSession; startAt: number } | null>(null)
  const [playError, setPlayError] = useState<string | null>(null)
  // A premiere without a ticket (D-112): the room offers seats (host) or a ticket instead.
  const [needsTicket, setNeedsTicket] = useState(false)
  const [playAttempt, setPlayAttempt] = useState(0)
  const [messages, setMessages] = useState<PartyMessage[]>([])
  const [typing, setTyping] = useState<{ by: string; name: string; at: number }[]>([])
  const [floating, setFloating] = useState<{ id: number; emoji: string; left: number }[]>([])
  const [panel, setPanel] = useState<'chat' | 'people'>('chat')
  const [notice, setNotice] = useState<string | null>(null)
  const [layout, setLayout] = useState<TileLayout>('strip')
  const { saver } = useMotionPolicy()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const playbackRef = useRef<PartyPlayback>(initial.playback)
  const offsetRef = useRef(offset)
  const selfUntil = useRef(0)
  const channel = `party:${party.id}`
  const canControl = party.role === 'host' || party.shared_control
  // The viewer's id among the members (the API's opaque id; the account id in mock mode).
  const myId = party.me || me.id
  const self: Person = useMemo(() => ({ ...me, id: myId }), [me, myId])

  // Each member is authorized to play the title on their own (rights, territory, age).
  useEffect(() => {
    const ac = new AbortController()
    api
      .playback(party.title.slug, null, ac.signal, 'mse', party.id)
      .then((ps) =>
        setSession({
          session: ps,
          // Join where the room is now.
          startAt: expectedPosition(
            playbackRef.current,
            offsetRef.current,
            Date.now(),
            ps.duration_sec,
          ),
        }),
      )
      .catch((err: unknown) => {
        if (!ac.signal.aborted) {
          setNeedsTicket(err instanceof ApiError && err.code === 'PREMIERE_TICKET_REQUIRED')
          setPlayError(err instanceof ApiError ? err.message : 'We could not start playback.')
        }
      })
    return () => ac.abort()
  }, [party.title.slug, party.id, playAttempt])

  useEffect(() => {
    const ac = new AbortController()
    socialApi
      .messages(party.id, ac.signal)
      .then((r) => setMessages(r.items))
      .catch(() => undefined)
    return () => ac.abort()
  }, [party.id])

  // Bring this member's video to the room's state.
  const apply = useCallback((pb: PartyPlayback) => {
    const v = videoRef.current
    if (!v || !Number.isFinite(v.duration)) return
    const expected = expectedPosition(pb, offsetRef.current, Date.now(), v.duration)
    const fix = correction(v.currentTime, expected, pb.playing && !v.paused, v.playbackRate !== 1)
    if (fix.kind === 'seek') {
      selfUntil.current = Date.now() + SELF_EVENT_MS
      v.playbackRate = 1
      v.currentTime = fix.to
    } else if (fix.kind === 'rate') {
      // A few percent faster or slower closes the gap without a visible jump.
      if (Math.abs(v.playbackRate - fix.rate) > 0.005) v.playbackRate = fix.rate
    } else if (v.playbackRate !== 1) {
      v.playbackRate = 1
    }
    if (pb.playing && v.paused && !v.ended) {
      selfUntil.current = Date.now() + SELF_EVENT_MS
      void v.play().catch(() => undefined)
    } else if (!pb.playing && !v.paused) {
      selfUntil.current = Date.now() + SELF_EVENT_MS
      v.pause()
    }
  }, [])

  useEffect(() => {
    return subscribe(channel, (m: RealtimeMessage) => {
      if (m.type === 'sync') {
        playbackRef.current = m.playback
        apply(m.playback)
      } else if (m.type === 'party') {
        // Members, host or settings changed: fetch the party again (a 404 means we were removed).
        socialApi
          .party(initial.id)
          .then((p) => {
            setParty(p)
            if (p.role !== 'host' && p.role !== 'member') router.push(`/parties/${p.id}`)
          })
          .catch((err: unknown) => {
            if (err instanceof ApiError && err.code === 'PARTY_NOT_FOUND') {
              router.push('/parties')
            }
          })
      } else if (m.type === 'chat_removed') {
        setMessages((list) => list.filter((x) => x.id !== m.message_id))
      } else if (m.type === 'chat') {
        setMessages((list) =>
          list.some((x) => x.id === m.message.id) ? list : [...list, m.message],
        )
        setTyping((t) => t.filter((x) => x.by !== m.message.author?.id))
      } else if (m.type === 'typing') {
        setTyping((t) => [
          ...t.filter((x) => x.by !== m.by),
          { by: m.by, name: m.name, at: Date.now() },
        ])
      } else if (m.type === 'reaction') {
        const id = Date.now() + Math.random()
        setFloating((f) => [...f.slice(-14), { id, emoji: m.emoji, left: 10 + Math.random() * 75 }])
        setTimeout(() => setFloating((f) => f.filter((x) => x.id !== id)), 2600)
      }
    })
  }, [channel, apply, initial.id, router])

  // A better clock than one response's timestamp: the quickest of a few pings (live only).
  useEffect(() => {
    const samples: ClockSample[] = []
    let stopped = false
    const read = async () => {
      const sample = await readClock(channel)
      if (stopped || !sample) return
      samples.push(sample)
      if (samples.length > CLOCK_SAMPLES) samples.shift()
      const best = bestOffset(samples)
      if (best !== null) offsetRef.current = best
    }
    const first = setTimeout(() => void read(), 1500)
    const id = setInterval(() => void read(), CLOCK_EVERY_MS)
    return () => {
      stopped = true
      clearTimeout(first)
      clearInterval(id)
    }
  }, [channel])

  // Drift check, and the host's own actions sent to the room.
  useEffect(() => {
    const id = setInterval(() => apply(playbackRef.current), SYNC_CHECK_MS)
    return () => clearInterval(id)
  }, [apply])

  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const onVideoElement = useCallback((v: HTMLVideoElement | null) => {
    videoRef.current = v
    setVideo(v)
  }, [])
  useEffect(() => {
    if (!video || !canControl) return
    const ac = new AbortController()
    const report = () => {
      if (Date.now() < selfUntil.current) return
      const pb = { position_sec: video.currentTime, playing: !video.paused }
      playbackRef.current = {
        ...pb,
        updated_at: new Date(Date.now() + offsetRef.current).toISOString(),
      }
      socialApi
        .setPlayback(party.id, pb)
        .then((saved) => {
          playbackRef.current = saved
        })
        .catch((err: unknown) =>
          setNotice(err instanceof ApiError ? err.message : 'Your change did not reach the room.'),
        )
    }
    video.addEventListener('play', report, { signal: ac.signal })
    video.addEventListener('pause', report, { signal: ac.signal })
    video.addEventListener('seeked', report, { signal: ac.signal })
    return () => ac.abort()
  }, [video, canControl, party.id])

  const react = (emoji: string) => {
    socialApi.react(party.id, emoji).catch(() => setNotice('Reaction not sent.'))
  }

  const refresh = (p: Party) => setParty(p)
  const act = async (fn: () => Promise<Party>) => {
    try {
      refresh(await fn())
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'That did not work.')
    }
  }

  const people = [party.host, ...party.members]
  const muted = party.muted.includes(myId)
  const byId = useMemo(
    () => Object.fromEntries([party.host, ...party.members].map((p) => [p.id, p])),
    [party.host, party.members],
  )

  return (
    <div className="flex h-dvh flex-col bg-black lg:flex-row max-lg:landscape:flex-row">
      <div className="flex w-full shrink-0 flex-col lg:min-w-0 lg:flex-1 lg:flex-row max-lg:landscape:min-w-0 max-lg:landscape:flex-1 max-lg:landscape:flex-row">
        <div className="relative aspect-video w-full shrink-0 lg:aspect-auto lg:h-full lg:min-w-0 lg:flex-1 max-lg:landscape:aspect-auto max-lg:landscape:h-dvh max-lg:landscape:min-w-0 max-lg:landscape:flex-1">
          {session ? (
            <Player
              layout="fill"
              session={session.session}
              startAt={session.startAt}
              heading={party.title.title}
              subheading={`Watch party · ${party.role === 'host' ? 'You’re hosting' : `Hosted by ${party.host.name}`}`}
              backHref="/parties"
              onProgress={() => undefined}
              onExpired={() => router.refresh()}
              onNext={null}
              playbackLocked={!canControl}
              onVideoElement={onVideoElement}
              extraControls={
                FEATURES.food
                  ? () => (
                      <Suspense fallback={null}>
                        <FoodLauncher
                          titleId={party.title.id}
                          partyId={party.id}
                          people={party.members.length + 1}
                        />
                      </Suspense>
                    )
                  : undefined
              }
              overlay={() => (
                <>
                  <FloatingReactions items={floating} />
                  {party.call.available && (
                    <div className="pointer-events-none absolute inset-0">
                      <CallTiles where="float" />
                    </div>
                  )}
                </>
              )}
            />
          ) : (
            <div className="grid h-full place-items-center text-center">
              {playError ? (
                <div role="alert" className="flex flex-col items-center gap-3 px-6">
                  <p className="font-semibold">{playError}</p>
                  {needsTicket && (
                    <Suspense fallback={null}>
                      <PartySeats
                        party={party}
                        onRetry={() => {
                          setPlayError(null)
                          setNeedsTicket(false)
                          setPlayAttempt((n) => n + 1)
                        }}
                      />
                    </Suspense>
                  )}
                  <Link href="/parties" className="text-accent-text underline">
                    Back to watch parties
                  </Link>
                </div>
              ) : (
                <span
                  aria-label="Loading video"
                  className="border-accent size-12 animate-spin rounded-full border-4 border-t-transparent motion-reduce:animate-none"
                />
              )}
            </div>
          )}
        </div>
        {/* The call's tile strip: below the film on portrait phones, beside it otherwise. */}
        {party.call.available && layout === 'strip' && (
          <div className="h-24 shrink-0 empty:hidden lg:h-auto lg:w-40 max-lg:landscape:h-auto max-lg:landscape:w-36">
            <CallTiles where="strip" />
          </div>
        )}
      </div>

      <aside className="bg-surface border-border flex min-h-0 w-full flex-1 flex-col border-t lg:w-96 lg:flex-none lg:border-t-0 lg:border-l max-lg:landscape:w-72 max-lg:landscape:flex-none max-lg:landscape:overflow-y-auto max-lg:landscape:border-t-0 max-lg:landscape:border-l">
        {party.call.available ? (
          <>
            <CallLayer
              party={party}
              people={byId}
              video={video}
              layout={layout}
              onLayout={setLayout}
              saver={saver}
              onParty={refresh}
              onNotice={setNotice}
            />
          </>
        ) : (
          <p className="text-muted px-4 pt-3 text-xs">
            {party.call.reason === 'KIDS_PROFILE'
              ? 'Voice and video calls aren’t available on kids profiles. Chat and reactions are.'
              : 'Calls are off for this party. Chat and reactions still work.'}
          </p>
        )}
        <div className="flex items-center gap-2 px-3 pt-3">
          <div role="tablist" aria-label="Party panel" className="flex gap-1">
            {(['chat', 'people'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={panel === t}
                onClick={() => setPanel(t)}
                className={`min-h-11 rounded-full px-4 text-sm font-semibold ${panel === t ? 'bg-text text-bg' : 'text-text-2 hover:text-text'}`}
              >
                {t === 'chat' ? 'Chat' : `People (${people.length})`}
              </button>
            ))}
          </div>
          {!canControl && (
            <p className="text-muted ml-auto text-xs">{party.host.name} controls playback</p>
          )}
        </div>
        <div role="group" aria-label="Reactions" className="flex justify-between gap-1 px-3 py-2">
          {REACTIONS.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => react(e)}
              aria-label={`React ${e}`}
              className="grid size-11 place-items-center rounded-full text-xl hover:bg-white/10"
            >
              {e}
            </button>
          ))}
        </div>
        {notice && (
          <p role="alert" className="text-accent-text px-4 text-xs">
            {notice}
          </p>
        )}
        {panel === 'chat' ? (
          <PartyChat
            partyId={party.id}
            channel={channel}
            messages={messages}
            typing={typing}
            me={self}
            people={people}
            disabled={muted ? 'The host muted you' : null}
            onSent={(m) =>
              setMessages((list) => (list.some((x) => x.id === m.id) ? list : [...list, m]))
            }
            isHost={party.role === 'host'}
            onRemoved={(keep) => setMessages((list) => list.filter(keep))}
          />
        ) : (
          <ul
            aria-label="People in the party"
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-2"
          >
            {people.map((p) => {
              const isHost = p.id === party.host.id
              const mutedNow = party.muted.includes(p.id)
              return (
                <li key={p.id} className="flex min-h-12 items-center gap-3">
                  <PersonAvatar person={p} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {p.id === myId ? `${p.name} (you)` : p.name}
                    {isHost && <span className="text-gold-text ml-2 text-xs">Host</span>}
                  </span>
                  {party.role === 'host' && !isHost && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void act(() => socialApi.muteMember(party.id, p.id, !mutedNow))
                        }
                        className="min-h-11 rounded-full px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        {mutedNow ? 'Unmute' : 'Mute'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(() => socialApi.transfer(party.id, p.id))}
                        className="min-h-11 rounded-full px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        Make host
                      </button>
                      <button
                        type="button"
                        onClick={() => void act(() => socialApi.removeMember(party.id, p.id))}
                        className="text-accent-text min-h-11 rounded-full px-3 text-xs font-semibold hover:bg-white/10"
                      >
                        Remove
                      </button>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <button
          type="button"
          onClick={() =>
            void socialApi
              .leave(party.id)
              .then(() => router.push('/parties'))
              .catch(() => setNotice('Could not leave. Try again.'))
          }
          className="text-text-2 hover:text-text border-border min-h-11 border-t text-sm"
        >
          {party.role === 'host' && party.members.length > 0
            ? 'Leave party (someone else hosts)'
            : party.role === 'host'
              ? 'Leave and end the party'
              : 'Leave party'}
        </button>
      </aside>
    </div>
  )
}

/** A party: the lobby before it starts or when it is over, the room while it is live. */
export function PartyRoom({ id }: { id: string }) {
  const { info } = useSession()
  return (
    <SignInGate
      next={`/parties/${id}`}
      title="Sign in to join the party"
      description="Watch parties are private and for accounts only. Sign in or create a free account, and you’ll come straight back here."
    >
      <PartyGate
        id={id}
        me={{
          id: info.user?.id ?? '',
          name: info.profile?.name ?? info.user?.display_name ?? '',
          avatar: info.profile?.avatar ?? 'ember',
          following: false,
        }}
      />
    </SignInGate>
  )
}

function PartyGate({ id, me }: { id: string; me: Person }) {
  const { load, reload, set } = usePartyData(id)
  const onChange = useCallback((p: Party | null) => (p ? set(p) : reload()), [set, reload])

  // A request waiting for approval checks back by itself.
  const pending = load.state === 'ready' && load.party.role === 'pending'
  useEffect(() => {
    if (!pending) return
    const t = setInterval(reload, 5000)
    return () => clearInterval(t)
  }, [pending, reload])

  if (load.state === 'loading') {
    return (
      <div
        aria-busy="true"
        className="bg-surface mx-auto mt-24 h-72 max-w-3xl animate-pulse rounded-3xl"
      />
    )
  }
  if (load.state === 'error') {
    return (
      <div
        role="alert"
        className="page-gutter mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 text-center"
      >
        <span className="orb-dot size-14" aria-hidden="true" />
        <h1 className="font-display text-2xl font-bold">
          {load.code === 'PARTY_NOT_FOUND' ? 'This party isn’t available' : 'Something went wrong'}
        </h1>
        <p className="text-text-2">{load.message}</p>
        <div className="flex gap-3">
          {load.code !== 'PARTY_NOT_FOUND' && (
            <button
              type="button"
              onClick={reload}
              className="bg-accent min-h-12 rounded-full px-6 font-semibold"
            >
              Retry
            </button>
          )}
          <Link
            href="/parties"
            className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-semibold"
          >
            Watch parties
          </Link>
        </div>
      </div>
    )
  }
  const { party, offset } = load
  const inRoom = (party.role === 'host' || party.role === 'member') && party.status === 'live'
  if (inRoom) return <Room key={party.id} party={party} offset={offset} me={me} />
  return <Lobby party={party} me={me} onChange={onChange} />
}
