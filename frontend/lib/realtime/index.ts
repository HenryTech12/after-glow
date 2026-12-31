// Realtime channels (spec 14, D-077): `party:{id}`, `circle:{title_id}`, `group:{id}`.
// Mock mode uses the in-browser layer in mocks/realtime.ts (loaded only when first used).
// Live mode uses one WebSocket to the API gateway. After a reconnect each channel asks for
// what it missed since the last event it saw (backfill). When sockets keep failing, or the
// network is 2G-class, channels that can poll do so instead. Data Saver asks the server for
// one batch every ~15 s and no reaction bursts. A socket refused for having too many open
// (other tabs or devices: close code 4429) polls instead and tries again a minute later.
import { isLive, LIVE_BASE } from '@/lib/api/client'
import type { RealtimeEvents, RealtimeMessage } from '@/lib/api/types'
import { getConnection } from '@/lib/network'

type Listener = (message: RealtimeMessage) => void

export interface ChannelOptions {
  /** Start after this event (the window's last_event_id), so nothing between is lost. */
  since?: string
  /** Where the viewer is in the film: the server sends no comments further on. */
  at?: () => number
  /** Data Saver: fewer, batched updates and no reaction bursts. */
  low?: boolean
  /** Fetches events after `since` over HTTP, for when sockets do not work. */
  poll?: (since: string | undefined, at: number) => Promise<RealtimeEvents>
}

/** Delay before reconnect attempt `n` (0-based): 1 s, 2 s, 4 s … capped at 30 s, with jitter. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** attempt)
  return Math.round(base * (0.75 + random() * 0.5))
}

/** Sockets that closed before opening, in a row, before channels switch to polling. */
export const FAILED_CONNECTS_BEFORE_POLLING = 3
export const POLL_MS = 5000
/** The gateway's close code for too many open sockets on this account or network (D-077). */
export const CONNECTION_LIMIT_CLOSE = 4429
export const LIMIT_RETRY_MS = 60_000
export const POLL_LOW_MS = 15_000

/** Whether this network is too poor to keep a socket open (2G-class). */
export function preferPolling(effectiveType: string | undefined): boolean {
  return effectiveType === 'slow-2g' || effectiveType === '2g'
}

interface Channel {
  listeners: Set<Listener>
  options: ChannelOptions
  last?: string
  timer?: ReturnType<typeof setTimeout>
}

const live = {
  socket: null as WebSocket | null,
  attempt: 0,
  failed: 0,
  polling: false,
  channels: new Map<string, Channel>(),
}

function liveUrl() {
  return `${LIVE_BASE.replace(/^http/, 'ws')}/api/v1/ws`
}

function subscribeFrame(name: string, ch: Channel) {
  return JSON.stringify({
    type: 'subscribe',
    channel: name,
    since: ch.last,
    at: ch.options.at?.(),
    rate: ch.options.low ? 'low' : undefined,
  })
}

function dispatch(name: string, message: RealtimeMessage) {
  const ch = live.channels.get(name)
  if (!ch) return
  if (message.id) ch.last = message.id
  for (const fn of ch.listeners) fn(message)
}

function handle(raw: unknown) {
  const message = raw as
    RealtimeMessage | { type: 'batch'; channel: string; events: RealtimeMessage[] }
  if (message.type === 'batch') {
    for (const event of message.events) dispatch(message.channel, event)
  } else {
    dispatch(message.channel, message)
  }
}

function startPolling() {
  if (live.polling) return
  live.polling = true
  for (const [name, ch] of live.channels) schedulePoll(name, ch, 0)
}

function stopPolling() {
  if (!live.polling) return
  live.polling = false
  for (const ch of live.channels.values()) clearTimeout(ch.timer)
}

function schedulePoll(name: string, ch: Channel, delay: number) {
  const poll = ch.options.poll
  if (!poll) return
  clearTimeout(ch.timer)
  ch.timer = setTimeout(async () => {
    if (live.channels.get(name) !== ch) return
    try {
      const r = await poll(ch.last, ch.options.at?.() ?? 0)
      if (r.gap) dispatch(name, { type: 'resync', channel: name })
      for (const e of r.events) dispatch(name, { ...e.event, id: e.id })
      ch.last = r.last_event_id || ch.last
      dispatch(name, { type: 'presence', channel: name, viewers: r.viewers })
    } catch {
      // Offline or refused: try again at the next turn.
    }
    schedulePoll(name, ch, ch.options.low ? POLL_LOW_MS : POLL_MS)
  }, delay)
}

function liveConnect() {
  if (live.socket || typeof WebSocket === 'undefined') return
  // On a 2G-class network polling stays: a socket would only keep dropping.
  if (live.polling && preferPolling(getConnection()?.effectiveType)) return
  const ws = new WebSocket(liveUrl())
  let opened = false
  live.socket = ws
  ws.onopen = () => {
    opened = true
    live.attempt = 0
    live.failed = 0
    stopPolling()
    for (const [name, ch] of live.channels) ws.send(subscribeFrame(name, ch))
  }
  ws.onmessage = (e: MessageEvent<string>) => {
    try {
      handle(JSON.parse(e.data))
    } catch {
      // A frame we cannot read is dropped; the next sync or a refetch catches up.
    }
  }
  ws.onclose = (e: CloseEvent) => {
    live.socket = null
    if (live.channels.size === 0) return
    if (e.code === CONNECTION_LIMIT_CLOSE) {
      // Too many sockets open elsewhere: poll, and ask again later rather than hammer.
      startPolling()
      setTimeout(liveConnect, LIMIT_RETRY_MS)
      return
    }
    if (!opened) live.failed++
    if (live.failed >= FAILED_CONNECTS_BEFORE_POLLING) startPolling()
    // Keep trying: once a socket opens again, polling stops.
    setTimeout(liveConnect, backoffMs(live.attempt++))
  }
}

function sendNow(data: string) {
  if (live.socket?.readyState === WebSocket.OPEN) live.socket.send(data)
}

// ---- Public API ---------------------------------------------------------------------------------

/** Circle, party and group channels go live with their areas; every channel with the whole app. */
function liveChannel(name: string): boolean {
  return isLive(
    name.startsWith('circle:')
      ? '/circles/live'
      : name.startsWith('party:')
        ? '/parties'
        : name.startsWith('group:')
          ? '/groups'
          : '/realtime',
  )
}

/** Listens on a channel until the returned function is called. */
export function subscribe(name: string, fn: Listener, options: ChannelOptions = {}): () => void {
  if (!liveChannel(name)) {
    let stop: (() => void) | null = null
    let cancelled = false
    void import('@/mocks/realtime').then((m) => {
      if (!cancelled) stop = m.subscribe(name, fn)
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }
  let ch = live.channels.get(name)
  if (!ch) {
    ch = { listeners: new Set(), options, last: options.since }
    live.channels.set(name, ch)
    if (options.poll && preferPolling(getConnection()?.effectiveType)) live.polling = true
    if (live.polling) {
      schedulePoll(name, ch, 0)
    } else {
      sendNow(subscribeFrame(name, ch))
    }
  }
  const own = ch
  own.listeners.add(fn)
  liveConnect()
  return () => {
    own.listeners.delete(fn)
    if (own.listeners.size === 0 && live.channels.get(name) === own) {
      clearTimeout(own.timer)
      live.channels.delete(name)
      sendNow(JSON.stringify({ type: 'unsubscribe', channel: name }))
    }
  }
}

/** Tells the server where the viewer is now (spoiler-safe filtering of live comments). */
export function position(name: string, at: number) {
  if (!liveChannel(name)) return
  sendNow(JSON.stringify({ type: 'position', channel: name, at }))
}

/** Sends a client event (typing) to the channel. Server-checked like every other write. */
export function send(message: RealtimeMessage) {
  if (!liveChannel(message.channel)) {
    void import('@/mocks/realtime').then((m) => m.publish(message))
    return
  }
  sendNow(JSON.stringify(message))
}

/** For tests: forget every channel and socket. */
export function resetRealtime() {
  for (const ch of live.channels.values()) clearTimeout(ch.timer)
  live.channels.clear()
  live.socket?.close()
  Object.assign(live, { socket: null, attempt: 0, failed: 0, polling: false })
}
