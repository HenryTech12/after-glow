// The party clock (D-080): reads the server's time over the realtime socket, so a member's
// position follows the room within a few tens of milliseconds. Party code only, loaded lazily:
// the server answers a ping on the room's own channel, so nothing is added to shared code.
import { isLive } from '@/lib/api/client'
import type { RealtimeMessage } from '@/lib/api/types'
import { send, subscribe } from '@/lib/realtime'

import type { ClockSample } from './sync'

const ANSWER_MS = 3000

/** One reading: when the ping left, the server's time, and when the answer came back. Null with
 * no live socket (mock mode) or no answer within 3 s. */
export function readClock(channel: string): Promise<ClockSample | null> {
  if (!isLive('/parties')) return Promise.resolve(null)
  const sent = Date.now()
  return new Promise((resolve) => {
    const done = (sample: ClockSample | null) => {
      clearTimeout(timer)
      stop()
      resolve(sample)
    }
    const stop = subscribe(channel, (m) => {
      const pong = m as unknown as { type: string; t?: number; server?: number }
      if (pong.type === 'pong' && pong.t === sent && typeof pong.server === 'number') {
        done({ sent, server: pong.server, received: Date.now() })
      }
    })
    const timer = setTimeout(() => done(null), ANSWER_MS)
    send({ type: 'ping', channel, t: sent } as unknown as RealtimeMessage)
  })
}
