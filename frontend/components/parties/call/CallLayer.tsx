'use client'

// The party call (D-081): participant tiles beside the film, and the call controls. Loaded only
// inside a party room, and the call engine (LiveKit) only once the person joins. The film is
// the main stage: tiles sit in a strip (beside it on landscape and desktop, below it on portrait
// phones), float small over a full-screen film, or hide. The call never stalls the film: it
// receives little or no video while the film struggles, and when the call drops, the film
// plays on.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { PersonAvatar } from '@/components/social/PersonAvatar'
import { ApiError, isLive } from '@/lib/api/client'
import { socialApi } from '@/lib/api/social'
import type { Party, Person } from '@/lib/api/types'
import { useMediaQuery } from '@/lib/hooks/useMediaQuery'
import { Ducker } from '@/lib/party/call/duck'
import {
  AUDIO_CAPTURE,
  type CallEngine,
  type CallPeer,
  initialSnapshot,
  loadEngine,
} from '@/lib/party/call/engine'
import type { SimulatedEngine } from '@/lib/party/call/simulated'
import { MOBILE_VIDEO_TILES, noteSpeakers, videoTiles } from '@/lib/party/call/tiles'

export type TileLayout = 'strip' | 'float' | 'hidden'

/** What the tile strips show, shared with CallTiles (rendered where the room places them). */
interface TilesView {
  layout: TileLayout
  tiles: React.ReactNode
}
let tilesView: TilesView | null = null
const tilesListeners = new Set<() => void>()
function showTiles(view: TilesView | null) {
  tilesView = view
  for (const fn of tilesListeners) fn()
}
const watchTiles = (fn: () => void) => {
  tilesListeners.add(fn)
  return () => {
    tilesListeners.delete(fn)
  }
}

/** The call's tiles, in the strip beside or below the film, or floating over it. */
export function CallTiles({ where }: { where: Exclude<TileLayout, 'hidden'> }) {
  const view = useSyncExternalStore(
    watchTiles,
    () => tilesView,
    () => null,
  )
  if (!view || view.layout !== where) return null
  return (
    <ul
      aria-label="People in the call"
      className={
        where === 'strip'
          ? 'flex h-full gap-2 overflow-auto p-2 lg:flex-col landscape:flex-col'
          : 'pointer-events-auto absolute right-3 bottom-24 z-20 flex max-h-[60%] flex-col gap-2 overflow-y-auto'
      }
    >
      {view.tiles}
    </ul>
  )
}

export interface CallLayerProps {
  party: Party
  /** Everyone in the party by member id, the viewer included. */
  people: Record<string, Person>
  /** The film: ducked while people talk, and watched for stalls. */
  video: HTMLVideoElement | null
  layout: TileLayout
  onLayout: (layout: TileLayout) => void
  saver: boolean
  onParty: (party: Party) => void
  onNotice: (text: string) => void
}

/** Two film stalls this close together pause call video for a while (the film comes first). */
const STALL_WINDOW_MS = 30_000
const FILM_FIRST_MS = 60_000
const HEADPHONES_KEY = 'afterglow:call-headphones-hint'

const noEngine = {
  subscribe: () => () => undefined,
  snapshot: initialSnapshot(),
}

function useEngineSnapshot(engine: CallEngine | null) {
  const subscribe = useCallback(
    (fn: () => void) => (engine ? engine.subscribe(fn) : noEngine.subscribe()),
    [engine],
  )
  const get = useCallback(() => (engine ? engine.snapshot() : noEngine.snapshot), [engine])
  return useSyncExternalStore(subscribe, get, () => noEngine.snapshot)
}

function Icon({
  name,
}: {
  name: 'mic' | 'mic-off' | 'cam' | 'cam-off' | 'flip' | 'leave' | 'tiles'
}) {
  const paths: Record<typeof name, string> = {
    mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v3',
    'mic-off':
      'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-7 9a7 7 0 0 0 14 0M12 19v3M3 3l18 18',
    cam: 'M3 7h12v10H3zM15 10l6-3v10l-6-3',
    'cam-off': 'M3 7h12v10H3zM15 10l6-3v10l-6-3M3 3l18 18',
    flip: 'M4 12a8 8 0 0 1 14-5l2-2v6h-6l2-2a5 5 0 0 0-9 3M20 12a8 8 0 0 1-14 5l-2 2v-6h6l-2 2a5 5 0 0 0 9-3',
    leave: 'M10 17l-5-5 5-5M5 12h11M14 4h5v16h-5',
    tiles: 'M3 4h8v7H3zM13 4h8v7h-8zM3 13h8v7H3zM13 13h8v7h-8z',
  }
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

function Tile({
  peer,
  person,
  engine,
  video,
  pinned,
  size,
  isHost,
  onPin,
  onMute,
  onRemove,
}: {
  peer: CallPeer
  person: Person | undefined
  engine: CallEngine
  video: boolean
  pinned: boolean
  size: 'sm' | 'lg'
  isHost: boolean
  onPin: () => void
  onMute: () => void
  onRemove: () => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !video) return
    return engine.attach(peer.id, el)
  }, [engine, peer.id, video, peer.camera])
  const label = `${peer.local ? 'You' : peer.name}${peer.speaking ? ', speaking' : ''}${peer.mic ? '' : ', mic off'}`
  return (
    <li
      aria-label={label}
      data-speaking={peer.speaking || undefined}
      className={`group bg-surface-2 relative shrink-0 overflow-hidden rounded-xl transition-shadow ${
        size === 'lg' ? 'aspect-video w-56' : 'aspect-video w-32'
      } ${peer.speaking ? 'ring-gold shadow-[0_0_18px_rgba(212,175,117,0.55)] ring-2' : ''}`}
    >
      {video ? (
        <video
          ref={ref}
          muted
          playsInline
          autoPlay
          className={`h-full w-full object-cover ${peer.local ? '-scale-x-100' : ''}`}
        />
      ) : (
        <div className="grid h-full place-items-center">
          {person ? (
            <PersonAvatar person={person} size="md" />
          ) : (
            <span className="text-text-2 text-lg font-bold">{peer.name.slice(0, 1)}</span>
          )}
        </div>
      )}
      <p className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/80 to-transparent px-2 pt-4 pb-1 text-xs">
        {!peer.mic && (
          <span className="text-accent-text" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              className="size-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM3 3l18 18" />
            </svg>
          </span>
        )}
        <span className="truncate font-semibold">{peer.local ? 'You' : peer.name}</span>
      </p>
      <div className="absolute top-1 right-1 flex gap-1 opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
        <button
          type="button"
          aria-pressed={pinned}
          aria-label={pinned ? `Unpin ${peer.name}` : `Pin ${peer.name}`}
          onClick={onPin}
          className="min-h-8 rounded-full bg-black/60 px-2 text-[11px] font-semibold"
        >
          {pinned ? 'Unpin' : 'Pin'}
        </button>
        {isHost && !peer.local && (
          <>
            <button
              type="button"
              aria-label={`Mute ${peer.name}`}
              disabled={!peer.mic}
              onClick={onMute}
              className="min-h-8 rounded-full bg-black/60 px-2 text-[11px] font-semibold disabled:opacity-40"
            >
              Mute
            </button>
            <button
              type="button"
              aria-label={`Remove ${peer.name} from the party`}
              onClick={onRemove}
              className="text-accent-text min-h-8 rounded-full bg-black/60 px-2 text-[11px] font-semibold"
            >
              Remove
            </button>
          </>
        )}
      </div>
    </li>
  )
}

/** Before joining: mic and camera start off; turning one on asks for it and shows a preview. */
function PreJoin({
  saver,
  onJoin,
  busy,
  error,
}: {
  saver: boolean
  onJoin: (choice: { mic: boolean; camera: boolean }) => void
  busy: boolean
  error: string | null
}) {
  const [mic, setMic] = useState(false)
  const [camera, setCamera] = useState(false)
  const [preview, setPreview] = useState<MediaStream | null>(null)
  const [denied, setDenied] = useState<string | null>(null)
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (ref.current) ref.current.srcObject = preview
  }, [preview])
  useEffect(() => () => preview?.getTracks().forEach((t) => t.stop()), [preview])

  const toggleCamera = async () => {
    if (camera) {
      setCamera(false)
      setPreview(null)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: 640, height: 360 },
      })
      setPreview(stream)
      setCamera(true)
      setDenied(null)
    } catch {
      setDenied('Camera blocked. Allow it in your browser settings to use it.')
    }
  }
  const toggleMic = async () => {
    if (mic) {
      setMic(false)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CAPTURE })
      stream.getTracks().forEach((t) => t.stop())
      setMic(true)
      setDenied(null)
    } catch {
      setDenied('Microphone blocked. Allow it in your browser settings to talk.')
    }
  }

  return (
    <section
      aria-label="Join the call"
      className="bg-surface-2 flex w-full flex-col gap-2 rounded-2xl p-3"
    >
      <div className="flex items-center gap-3">
        <div className="bg-bg grid aspect-video w-28 shrink-0 place-items-center overflow-hidden rounded-lg">
          {camera ? (
            <video
              ref={ref}
              muted
              playsInline
              autoPlay
              aria-label="Your camera preview"
              className="h-full w-full -scale-x-100 object-cover"
            />
          ) : (
            <span className="text-muted text-xs">Camera off</span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-sm font-semibold">Talk while you watch</p>
          <p className="text-text-2 text-xs">
            {saver
              ? 'Data Saver is on: voice only.'
              : 'Mic and camera start off. Turn on what you want.'}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={mic}
          onClick={() => void toggleMic()}
          className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold ${mic ? 'bg-text text-bg' : 'bg-surface'}`}
        >
          <Icon name={mic ? 'mic' : 'mic-off'} />
          {mic ? 'Mic on' : 'Mic off'}
        </button>
        {!saver && (
          <button
            type="button"
            aria-pressed={camera}
            onClick={() => void toggleCamera()}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold ${camera ? 'bg-text text-bg' : 'bg-surface'}`}
          >
            <Icon name={camera ? 'cam' : 'cam-off'} />
            {camera ? 'Camera on' : 'Camera off'}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            preview?.getTracks().forEach((t) => t.stop())
            setPreview(null)
            onJoin({ mic, camera: camera && !saver })
          }}
          className="bg-accent hover:bg-accent-hover ml-auto min-h-11 rounded-full px-5 text-sm font-semibold disabled:opacity-60"
        >
          {busy ? 'Joining…' : 'Join call'}
        </button>
      </div>
      {(denied ?? error) && (
        <p role="alert" className="text-accent-text text-xs">
          {denied ?? error}
        </p>
      )}
    </section>
  )
}

export default function CallLayer({
  party,
  people,
  video,
  layout,
  onLayout,
  saver,
  onParty,
  onNotice,
}: CallLayerProps) {
  const [engine, setEngine] = useState<CallEngine | null>(null)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const [filmFirstUntil, setFilmFirstUntil] = useState(0)
  const [hint, setHint] = useState<string | null>(null)
  const [talking, setTalking] = useState(false)
  const snap = useEngineSnapshot(engine)
  const coarse = useMediaQuery('(pointer: coarse)')
  const isHost = party.role === 'host'
  const inCall = engine !== null && (snap.state === 'connected' || snap.state === 'reconnecting')
  const names = useMemo(
    () => Object.fromEntries(Object.entries(people).map(([id, p]) => [id, p.name])),
    [people],
  )

  // Most recent speakers come first for the limited video tiles.
  const speakingIds = snap.peers.filter((p) => p.speaking && !p.local).map((p) => p.id)
  const speakingKey = speakingIds.join(',')
  const [seenSpeakers, setSeenSpeakers] = useState('')
  if (speakingKey !== seenSpeakers) {
    setSeenSpeakers(speakingKey)
    if (speakingKey) setRecent((r) => noteSpeakers(r, speakingKey.split(',')))
  }

  // The film gets quieter while someone talks.
  const ducker = useRef<Ducker | null>(null)
  useEffect(() => {
    if (!video || !inCall) return
    const d = new Ducker(video)
    ducker.current = d
    return () => {
      d.dispose()
      ducker.current = null
    }
  }, [video, inCall])
  useEffect(() => {
    ducker.current?.speaking(speakingKey !== '')
  }, [speakingKey])

  // The film comes first: when it stalls twice in a short while, call video pauses for a minute.
  useEffect(() => {
    if (!video || !inCall) return
    const stalls: number[] = []
    const onWaiting = () => {
      const t = Date.now()
      stalls.push(t)
      while (stalls.length && t - (stalls[0] ?? t) > STALL_WINDOW_MS) stalls.shift()
      if (stalls.length >= 2) {
        setFilmFirstUntil(t + FILM_FIRST_MS)
        stalls.length = 0
      }
    }
    video.addEventListener('waiting', onWaiting)
    return () => video.removeEventListener('waiting', onWaiting)
  }, [video, inCall])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (filmFirstUntil <= now) return
    const t = setTimeout(() => setNow(Date.now()), filmFirstUntil - now + 50)
    return () => clearTimeout(t)
  }, [filmFirstUntil, now])
  const filmFirst = filmFirstUntil > now

  const maxTiles = coarse ? MOBILE_VIDEO_TILES : Math.max(1, party.call.video_slots)
  const visible = useMemo(
    () => videoTiles(snap.peers, { pinned, max: maxTiles, recentSpeakers: recent }),
    [snap.peers, pinned, maxTiles, recent],
  )
  const paused = saver || filmFirst
  useEffect(() => {
    engine?.setVideoBudget({
      visible: visible.filter((id) => !snap.peers.find((p) => p.id === id)?.local),
      pinned,
      paused,
    })
  }, [engine, visible, pinned, paused, snap.peers])

  // The party changed (someone left or was removed): the simulated room follows.
  useEffect(() => {
    ;(engine as Partial<SimulatedEngine> | null)?.roster?.(names)
  }, [engine, names])

  // Data Saver turns the camera off.
  useEffect(() => {
    if (saver && snap.camera && engine) {
      void engine.setCamera(false).then(() => socialApi.camera(party.id, false))
    }
  }, [saver, snap.camera, engine, party.id])

  // Leaving the room leaves the call.
  useEffect(
    () => () => {
      void engine?.leave()
    },
    [engine],
  )

  const fail = (err: unknown, fallback: string) =>
    onNotice(err instanceof ApiError ? err.message : fallback)

  const join = async (choice: { mic: boolean; camera: boolean }) => {
    setJoining(true)
    setJoinError(null)
    try {
      let camera = choice.camera
      if (camera) {
        try {
          await socialApi.camera(party.id, true)
        } catch (err) {
          camera = false
          fail(err, 'Your camera could not be turned on. Voice still works.')
        }
      }
      const [next, ticket] = await Promise.all([
        loadEngine(isLive('/parties'), names),
        socialApi.callToken(party.id),
      ])
      await next.join(ticket, { mic: choice.mic, camera })
      setEngine(next)
      if (typeof sessionStorage !== 'undefined' && !sessionStorage.getItem(HEADPHONES_KEY)) {
        sessionStorage.setItem(HEADPHONES_KEY, '1')
        setHint('Headphones work best: the film won’t echo into your mic.')
      }
    } catch (err) {
      setJoinError(
        err instanceof ApiError
          ? err.message
          : 'The call could not connect. The film keeps playing.',
      )
    } finally {
      setJoining(false)
    }
  }

  const toggleMic = async () => {
    if (!engine) return
    try {
      await engine.setMic(!snap.mic)
    } catch {
      onNotice('Microphone blocked. Allow it in your browser settings to talk.')
    }
  }

  const toggleCamera = async () => {
    if (!engine) return
    try {
      if (snap.camera) {
        await engine.setCamera(false)
        await socialApi.camera(party.id, false)
      } else {
        await socialApi.camera(party.id, true)
        await engine.setCamera(true)
      }
    } catch (err) {
      if (!snap.camera) void socialApi.camera(party.id, false).catch(() => undefined)
      fail(err, 'Camera blocked. Allow it in your browser settings to use it.')
    }
  }

  const leave = async () => {
    const hadCamera = snap.camera
    await engine?.leave()
    setEngine(null)
    if (hadCamera) void socialApi.camera(party.id, false).catch(() => undefined)
  }

  // Push to talk: hold the button, or the space bar outside text fields.
  const talk = useCallback(
    (on: boolean) => {
      if (!engine) return
      setTalking(on)
      void engine.setMic(on).catch(() => undefined)
    },
    [engine],
  )
  useEffect(() => {
    if (!inCall || (snap.mic && !talking)) return
    const typing = (e: KeyboardEvent) =>
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(e.target.tagName))
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || typing(e)) return
      e.preventDefault()
      talk(true)
    }
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || typing(e)) return
      talk(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [inCall, snap.mic, talking, talk])

  const hostMute = async (peerId: string) => {
    try {
      await socialApi.callMute(party.id, peerId)
      ;(engine as Partial<SimulatedEngine> | null)?.mutedRemote?.(peerId)
    } catch (err) {
      fail(err, 'Could not mute them.')
    }
  }
  const muteAll = async () => {
    try {
      await socialApi.callMuteAll(party.id)
      ;(engine as Partial<SimulatedEngine> | null)?.mutedAll?.()
      onNotice('Everyone else is muted. They can unmute themselves.')
    } catch (err) {
      fail(err, 'Could not mute everyone.')
    }
  }
  const remove = async (peerId: string) => {
    try {
      onParty(await socialApi.removeMember(party.id, peerId))
    } catch (err) {
      fail(err, 'Could not remove them.')
    }
  }
  const lock = async () => {
    try {
      onParty(await socialApi.updateParty(party.id, { locked: !party.locked }))
    } catch (err) {
      fail(err, 'Could not change the lock.')
    }
  }

  const nextLayout: Record<TileLayout, TileLayout> = {
    strip: 'float',
    float: 'hidden',
    hidden: 'strip',
  }
  const layoutLabel: Record<TileLayout, string> = {
    strip: 'Tiles: beside the film',
    float: 'Tiles: floating over the film',
    hidden: 'Tiles: hidden',
  }

  const ordered = [...snap.peers].sort((a, b) => {
    if (a.id === pinned) return -1
    if (b.id === pinned) return 1
    return 0
  })
  const tiles = (size: (p: CallPeer) => 'sm' | 'lg') =>
    engine &&
    ordered.map((p) => (
      <Tile
        key={p.id}
        peer={p}
        person={people[p.id]}
        engine={engine}
        video={p.camera && visible.includes(p.id) && (p.local || !paused)}
        pinned={pinned === p.id}
        size={size(p)}
        isHost={isHost}
        onPin={() => setPinned((x) => (x === p.id ? null : p.id))}
        onMute={() => void hostMute(p.id)}
        onRemove={() => void remove(p.id)}
      />
    ))

  const status =
    snap.state === 'dropped' && engine
      ? 'The call dropped. The film keeps playing.'
      : snap.state === 'removed'
        ? 'The host removed you from the call.'
        : null

  const controls = (
    <div className="flex flex-col gap-2 px-3 pt-2">
      {(snap.mic || snap.camera) && (
        <p
          role="status"
          className="bg-accent/20 text-accent-text inline-flex items-center gap-2 self-start rounded-full px-3 py-1 text-xs font-semibold"
        >
          <span
            className="bg-live size-2 animate-pulse rounded-full motion-reduce:animate-none"
            aria-hidden="true"
          />
          {snap.mic && snap.camera ? 'Mic and camera on' : snap.mic ? 'Mic on' : 'Camera on'}
        </p>
      )}
      {!engine || snap.state === 'left' || snap.state === 'dropped' || snap.state === 'removed' ? (
        <>
          {status && (
            <p role="status" className="text-gold-text text-xs">
              {status}
            </p>
          )}
          <PreJoin
            saver={saver}
            busy={joining}
            error={joinError}
            onJoin={(c) => {
              setEngine(null)
              void join(c)
            }}
          />
        </>
      ) : (
        <div
          role="toolbar"
          aria-label="Call controls"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={snap.mic}
            onClick={() => void toggleMic()}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold ${snap.mic ? 'bg-text text-bg' : 'bg-surface-2'}`}
          >
            <Icon name={snap.mic ? 'mic' : 'mic-off'} />
            {snap.mic ? 'Mute' : 'Unmute'}
          </button>
          {(!snap.mic || talking) && (
            <button
              type="button"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                talk(true)
              }}
              onPointerUp={() => talk(false)}
              onPointerCancel={() => talk(false)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                  e.preventDefault()
                  talk(true)
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') talk(false)
              }}
              aria-pressed={talking}
              className={`min-h-11 rounded-full px-3 text-sm font-semibold select-none ${talking ? 'bg-gold text-bg' : 'bg-surface-2'}`}
            >
              {talking ? 'Talking…' : 'Hold to talk'}
            </button>
          )}
          {!saver && (
            <button
              type="button"
              aria-pressed={snap.camera}
              onClick={() => void toggleCamera()}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold ${snap.camera ? 'bg-text text-bg' : 'bg-surface-2'}`}
            >
              <Icon name={snap.camera ? 'cam' : 'cam-off'} />
              {snap.camera ? 'Stop camera' : 'Camera'}
            </button>
          )}
          {snap.camera && coarse && (
            <button
              type="button"
              onClick={() =>
                void engine.flipCamera().catch(() => onNotice('Could not switch cameras.'))
              }
              aria-label={snap.facing === 'user' ? 'Use the back camera' : 'Use the front camera'}
              className="bg-surface-2 grid size-11 place-items-center rounded-full"
            >
              <Icon name="flip" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onLayout(nextLayout[layout])}
            aria-label={`${layoutLabel[layout]}. Change`}
            title={layoutLabel[layout]}
            className="bg-surface-2 grid size-11 place-items-center rounded-full"
          >
            <Icon name="tiles" />
          </button>
          {isHost && (
            <>
              <button
                type="button"
                onClick={() => void muteAll()}
                className="bg-surface-2 min-h-11 rounded-full px-3 text-sm font-semibold"
              >
                Mute all
              </button>
              <button
                type="button"
                aria-pressed={party.locked}
                onClick={() => void lock()}
                className="bg-surface-2 min-h-11 rounded-full px-3 text-sm font-semibold"
              >
                {party.locked ? 'Unlock room' : 'Lock room'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void leave()}
            className="text-accent-text bg-surface-2 ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold"
          >
            <Icon name="leave" />
            Leave call
          </button>
        </div>
      )}
      {snap.state === 'reconnecting' && engine && (
        <p role="status" className="text-gold-text text-xs">
          Reconnecting the call… the film keeps playing.
        </p>
      )}
      {snap.mutedByHost && (
        <p role="status" className="text-gold-text text-xs">
          The host muted your mic. You can unmute when you’re ready.
        </p>
      )}
      {filmFirst && inCall && !saver && (
        <p role="status" className="text-text-2 text-xs">
          Video tiles are paused for a minute so the film plays smoothly. Voice is still on.
        </p>
      )}
      {hint && (
        <p role="status" className="text-text-2 flex items-center gap-2 text-xs">
          {hint}
          <button
            type="button"
            onClick={() => setHint(null)}
            className="min-h-9 px-2 font-semibold underline"
          >
            OK
          </button>
        </p>
      )}
    </div>
  )

  const tileNodes = inCall ? tiles((p) => (p.id === pinned ? 'lg' : 'sm')) : null
  useEffect(() => {
    showTiles(tileNodes ? { layout, tiles: tileNodes } : null)
  })
  useEffect(() => () => showTiles(null), [])

  return controls
}
