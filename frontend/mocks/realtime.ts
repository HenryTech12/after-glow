// Mock realtime layer (spec 14): channels of `{type, channel, ...}` messages. Messages reach
// every subscriber in this tab and, through a BroadcastChannel, other tabs of this browser, so
// two tabs behave like two people in one room. In a simulated party (a seeded host, D-042) it
// also plays the other people's part: the host's sync beats, chat lines and reactions.
import type { RealtimeMessage } from '../lib/api/types.ts'
import { PARTY_REACTIONS, simulatedChat, simulationOf } from './data/social.ts'

type Listener = (message: RealtimeMessage) => void

const listeners = new Map<string, Set<Listener>>()
const simulations = new Map<string, () => void>()
let bus: BroadcastChannel | null | undefined

function deliver(message: RealtimeMessage) {
  for (const fn of listeners.get(message.channel) ?? []) fn(message)
}

function broadcast(): BroadcastChannel | null {
  if (bus !== undefined) return bus
  bus = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('afterglow-mock-rt')
  if (bus) bus.onmessage = (e: MessageEvent<RealtimeMessage>) => deliver(e.data)
  return bus
}

/** Sends to everyone on the channel: this tab and the browser's other tabs. */
export function publish(message: RealtimeMessage) {
  deliver(message)
  broadcast()?.postMessage(message)
}

export function subscribe(channel: string, fn: Listener): () => void {
  broadcast()
  let set = listeners.get(channel)
  if (!set) listeners.set(channel, (set = new Set()))
  set.add(fn)
  if (set.size === 1) startSimulation(channel)
  return () => {
    set.delete(fn)
    if (set.size === 0) {
      listeners.delete(channel)
      simulations.get(channel)?.()
      simulations.delete(channel)
    }
  }
}

// Spoiler-free lines the seed people say in a simulated party.
const LINES = [
  'This soundtrack though 🎶',
  'I did not see that coming',
  'Who else is getting hungry?',
  'Look at the colours in this scene',
  'Okay this is my favourite part',
  'Hahaha the face 😂',
  'Pause for snacks? Just kidding',
  'The camera work here is so good',
  'Chills.',
  'I need the next one already',
]

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T

function startCircleSimulation(channel: string) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const loop = () => {
    if (stopped) return
    publish({ type: 'reaction', channel, emoji: pick(PARTY_REACTIONS), by: 'viewer' })
    timer = setTimeout(loop, 2500 + Math.random() * 5000)
  }
  timer = setTimeout(loop, 3000)
  simulations.set(channel, () => {
    stopped = true
    clearTimeout(timer)
  })
}

function startSimulation(channel: string) {
  if (channel.startsWith('circle:') && typeof window !== 'undefined') {
    startCircleSimulation(channel)
    return
  }
  const match = /^party:(.+)$/.exec(channel)
  if (!match?.[1] || typeof window === 'undefined') return
  const partyId = match[1]
  const timers: ReturnType<typeof setTimeout>[] = []
  let stopped = false

  const beat = () => {
    const sim = simulationOf(partyId)
    if (!sim?.live || !sim.simulated) return
    publish({ type: 'sync', channel, playback: sim.playback, by: 'host' })
  }
  const say = () => {
    if (stopped) return
    const sim = simulationOf(partyId)
    if (sim?.live && sim.people.length) {
      const who = pick(sim.people)
      publish({ type: 'typing', channel, by: who.id, name: who.name })
      timers.push(
        setTimeout(() => {
          const message = simulatedChat(partyId, who.id, pick(LINES))
          if (message && !stopped) publish({ type: 'chat', channel, message })
        }, 1500),
      )
    }
    timers.push(setTimeout(say, 9000 + Math.random() * 7000))
  }
  const reactLoop = () => {
    if (stopped) return
    const sim = simulationOf(partyId)
    if (sim?.live && sim.people.length) {
      publish({ type: 'reaction', channel, emoji: pick(PARTY_REACTIONS), by: pick(sim.people).id })
    }
    timers.push(setTimeout(reactLoop, 3000 + Math.random() * 4000))
  }

  const sync = setInterval(beat, 5000)
  timers.push(setTimeout(say, 4000), setTimeout(reactLoop, 2000))
  simulations.set(channel, () => {
    stopped = true
    clearInterval(sync)
    for (const t of timers) clearTimeout(t)
  })
}
