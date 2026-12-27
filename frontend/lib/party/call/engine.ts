// The party call layer (D-081): voice and small camera tiles beside the film. The film is never
// in the call: every member streams it from the CDN themselves. Two engines share this shape:
// LiveKit (live) and a simulated room (mock mode). Both are loaded only when someone opens the
// call, so no party page pays for them up front and /watch never does.
import type { CallToken } from '@/lib/api/types'

export type CallState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  /** The connection was lost; the film keeps playing and the call can be rejoined. */
  | 'dropped'
  /** The host removed this person from the call. */
  | 'removed'
  | 'left'

export interface CallPeer {
  /** The member id (LiveKit identity). */
  id: string
  name: string
  local: boolean
  speaking: boolean
  mic: boolean
  camera: boolean
}

export interface CallSnapshot {
  state: CallState
  peers: CallPeer[]
  mic: boolean
  camera: boolean
  facing: 'user' | 'environment'
  /** The host muted this person's mic (shown until they turn it back on). */
  mutedByHost: boolean
  error: string | null
}

export interface VideoBudget {
  /** Peers whose camera is shown as video; everyone else is an avatar (no video received). */
  visible: readonly string[]
  /** A pinned tile gets a better layer. */
  pinned: string | null
  /** Receive no video at all (Data Saver, or the film is struggling). */
  paused: boolean
}

export interface CallEngine {
  snapshot(): CallSnapshot
  subscribe(fn: () => void): () => void
  join(ticket: CallToken, options: { mic: boolean; camera: boolean }): Promise<void>
  setMic(on: boolean): Promise<void>
  /** The server has already given this person a camera slot when this is called with true. */
  setCamera(on: boolean): Promise<void>
  flipCamera(): Promise<void>
  setVideoBudget(budget: VideoBudget): void
  /** Shows a peer's camera in a video element; returns a function that stops it. */
  attach(peerId: string, el: HTMLVideoElement): () => void
  leave(): Promise<void>
}

/** Microphone processing for a room next to a film's soundtrack. */
export const AUDIO_CAPTURE = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
} as const

export const initialSnapshot = (): CallSnapshot => ({
  state: 'idle',
  peers: [],
  mic: false,
  camera: false,
  facing: 'user',
  mutedByHost: false,
  error: null,
})

/** Small observable store the engines build on. */
export class Store {
  private value: CallSnapshot = initialSnapshot()
  private listeners = new Set<() => void>()
  get(): CallSnapshot {
    return this.value
  }
  set(patch: Partial<CallSnapshot>) {
    this.value = { ...this.value, ...patch }
    for (const fn of this.listeners) fn()
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}

/** The engine for this build: LiveKit when the parties area is live, else the simulated room. */
export async function loadEngine(
  live: boolean,
  names: Record<string, string>,
): Promise<CallEngine> {
  if (live) {
    const m = await import('./livekit')
    return new m.LiveKitEngine(names)
  }
  const m = await import('./simulated')
  return new m.SimulatedEngine(names)
}
