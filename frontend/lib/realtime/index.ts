// Realtime channels (spec 14): `party:{id}`, `circle:{title_id}`, `group:{id}`.
// Mock mode uses the in-browser layer in mocks/realtime.ts (loaded only when first used);
// live mode uses one WebSocket to the API gateway, resubscribing after a reconnect.
import { API_MODE, LIVE_BASE } from '@/lib/api/client'
import type { RealtimeMessage } from '@/lib/api/types'

type Listener = (message: RealtimeMessage) => void

/** Delay before reconnect attempt `n` (0-based): 1 s, 2 s, 4 s … capped at 30 s, with jitter. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** attempt)
  return Math.round(base * (0.75 + random() * 0.5))
}

// ---- Live transport -----------------------------------------------------------------------------

const live = {
  socket: null as WebSocket | null,
  attempt: 0,
  listeners: new Map<string, Set<Listener>>(),
  queue: [] as string[],
}

function liveUrl() {
  return `${LIVE_BASE.replace(/^http/, 'ws')}/api/v1/ws`
}

function liveSend(frame: object) {
  const data = JSON.stringify(frame)
  if (live.socket?.readyState === WebSocket.OPEN) live.socket.send(data)
  else live.queue.push(data)
}

function liveConnect() {
  if (live.socket || typeof WebSocket === 'undefined') return
  const ws = new WebSocket(liveUrl())
  live.socket = ws
  ws.onopen = () => {
    live.attempt = 0
    for (const channel of live.listeners.keys())
      ws.send(JSON.stringify({ type: 'subscribe', channel }))
    for (const data of live.queue.splice(0)) ws.send(data)
  }
  ws.onmessage = (e: MessageEvent<string>) => {
    try {
      const message = JSON.parse(e.data) as RealtimeMessage
      for (const fn of live.listeners.get(message.channel) ?? []) fn(message)
    } catch {
      // A frame we cannot read is dropped; the next sync or a refetch catches up.
    }
  }
  ws.onclose = () => {
    live.socket = null
    if (live.listeners.size === 0) return
    setTimeout(liveConnect, backoffMs(live.attempt++))
  }
}

// ---- Public API ---------------------------------------------------------------------------------

/** Listens on a channel until the returned function is called. */
export function subscribe(channel: string, fn: Listener): () => void {
  if (API_MODE === 'mock') {
    let stop: (() => void) | null = null
    let cancelled = false
    void import('@/mocks/realtime').then((m) => {
      if (!cancelled) stop = m.subscribe(channel, fn)
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }
  let set = live.listeners.get(channel)
  if (!set) {
    live.listeners.set(channel, (set = new Set()))
    liveSend({ type: 'subscribe', channel })
  }
  set.add(fn)
  liveConnect()
  return () => {
    set.delete(fn)
    if (set.size === 0) {
      live.listeners.delete(channel)
      liveSend({ type: 'unsubscribe', channel })
    }
  }
}

/** Sends a client event (typing) to the channel. Server-checked like every other write. */
export function send(message: RealtimeMessage) {
  if (API_MODE === 'mock') {
    void import('@/mocks/realtime').then((m) => m.publish(message))
    return
  }
  liveSend(message)
}
