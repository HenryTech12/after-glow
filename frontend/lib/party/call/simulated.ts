// The call engine for mock mode (D-081): the room's other members are simulated (they talk now
// and then, and a couple have a camera on, drawn on a canvas), while this device's mic and
// camera are real, asked for only when turned on. It lets the whole call UI be used and tested
// with no SFU. Not part of a live build's call path: loadEngine picks LiveKit there.
import type { CallToken } from '@/lib/api/types'
import { rngFor } from '@/lib/art/random'

import {
  AUDIO_CAPTURE,
  type CallEngine,
  type CallPeer,
  type CallSnapshot,
  Store,
  type VideoBudget,
} from './engine'

const TALK_EVERY_MS = 2600

interface Remote extends CallPeer {
  canvas: HTMLCanvasElement | null
  stream: MediaStream | null
}

export class SimulatedEngine implements CallEngine {
  private readonly store = new Store()
  private remotes: Remote[] = []
  private local: { id: string; audio: MediaStream | null; video: MediaStream | null } = {
    id: '',
    audio: null,
    video: null,
  }
  private timer: ReturnType<typeof setInterval> | null = null
  private budget: VideoBudget = { visible: [], pinned: null, paused: false }
  private frame = 0

  constructor(private readonly names: Record<string, string>) {}

  snapshot(): CallSnapshot {
    return this.store.get()
  }

  subscribe(fn: () => void) {
    return this.store.subscribe(fn)
  }

  async join(ticket: CallToken, options: { mic: boolean; camera: boolean }) {
    this.store.set({ state: 'connecting', error: null })
    this.local.id = ticket.identity
    const random = rngFor(ticket.room)
    this.remotes = Object.entries(this.names)
      .filter(([id]) => id !== ticket.identity)
      .map(([id, name], i) => ({
        id,
        name,
        local: false,
        speaking: false,
        mic: true,
        camera: i < 2,
        canvas: null,
        stream: null,
      }))
    // Remote members take turns talking.
    this.timer = setInterval(() => {
      if (this.remotes.length === 0) return
      const pick = Math.floor(random() * (this.remotes.length + 1))
      this.remotes = this.remotes.map((r, i) => ({ ...r, speaking: i === pick && r.mic }))
      this.publish()
    }, TALK_EVERY_MS)
    if (options.mic) await this.setMic(true)
    if (options.camera && ticket.can_video) await this.setCamera(true)
    this.store.set({ state: 'connected' })
    this.publish()
    if (typeof window !== 'undefined') {
      ;(window as unknown as { __afterglowCall?: SimulatedEngine }).__afterglowCall = this
    }
  }

  async setMic(on: boolean) {
    if (on && !this.local.audio) {
      this.local.audio = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CAPTURE })
    }
    if (!on) this.stop('audio')
    this.store.set({ mic: on, mutedByHost: false })
    this.publish()
  }

  async setCamera(on: boolean) {
    if (on && !this.local.video) {
      this.local.video = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.store.get().facing, width: 640, height: 360 },
      })
    }
    if (!on) this.stop('video')
    this.store.set({ camera: on })
    this.publish()
  }

  async flipCamera() {
    const facing = this.store.get().facing === 'user' ? 'environment' : 'user'
    this.store.set({ facing })
    if (this.local.video) {
      this.stop('video')
      this.local.video = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing, width: 640, height: 360 },
      })
      this.publish()
    }
  }

  setVideoBudget(budget: VideoBudget) {
    this.budget = budget
  }

  attach(peerId: string, el: HTMLVideoElement) {
    const stream = peerId === this.local.id ? this.local.video : this.remoteStream(peerId)
    if (!stream) return () => undefined
    el.srcObject = stream
    void el.play().catch(() => undefined)
    return () => {
      if (el.srcObject === stream) el.srcObject = null
    }
  }

  async leave() {
    this.close('left')
  }

  // ---- What the API does to a live room, played out locally -------------------------------

  /** The host muted someone (LiveKit does this on the server). */
  mutedRemote(peerId: string) {
    this.remotes = this.remotes.map((r) =>
      r.id === peerId ? { ...r, mic: false, speaking: false } : r,
    )
    this.publish()
  }

  /** The host muted everyone else. */
  mutedAll() {
    this.remotes = this.remotes.map((r) => ({ ...r, mic: false, speaking: false }))
    this.publish()
  }

  /** The party's members changed (someone left or was removed). */
  roster(names: Record<string, string>) {
    this.remotes = this.remotes.filter((r) => r.id in names)
    this.publish()
  }

  /** For tests: the connection to the call is lost (the film must carry on). */
  drop() {
    this.close('dropped')
  }

  // ---- internals --------------------------------------------------------------------------

  private close(state: 'left' | 'dropped') {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stop('audio')
    this.stop('video')
    for (const r of this.remotes) for (const t of r.stream?.getTracks() ?? []) t.stop()
    this.remotes = []
    this.store.set({ state, peers: [], mic: false, camera: false })
  }

  private stop(kind: 'audio' | 'video') {
    const stream = kind === 'audio' ? this.local.audio : this.local.video
    for (const t of stream?.getTracks() ?? []) t.stop()
    if (kind === 'audio') this.local.audio = null
    else this.local.video = null
  }

  /** A remote camera, drawn on a canvas, made only while the tile is shown. */
  private remoteStream(peerId: string): MediaStream | null {
    const r = this.remotes.find((x) => x.id === peerId)
    if (!r?.camera || this.budget.paused || typeof document === 'undefined') return null
    if (r.stream) return r.stream
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    if (typeof canvas.captureStream !== 'function') return null
    const ctx = canvas.getContext('2d')
    const draw = () => {
      if (!ctx || !this.remotes.includes(r)) return
      this.frame++
      const g = ctx.createLinearGradient(0, 0, 320, 180)
      g.addColorStop(0, '#3A0A10')
      g.addColorStop(1, r.speaking ? '#B5523A' : '#1B1B1B')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, 320, 180)
      ctx.fillStyle = '#F4F1EB'
      ctx.font = '600 56px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(r.name.slice(0, 1).toUpperCase(), 160, 110 + Math.sin(this.frame / 12) * 4)
      setTimeout(draw, 1000 / 12)
    }
    draw()
    r.canvas = canvas
    r.stream = canvas.captureStream(12)
    return r.stream
  }

  private publish() {
    const s = this.store.get()
    const me: CallPeer = {
      id: this.local.id,
      name: this.names[this.local.id] ?? 'You',
      local: true,
      speaking: false,
      mic: s.mic,
      camera: s.camera,
    }
    this.store.set({
      peers: [
        me,
        ...this.remotes.map((r) => ({
          id: r.id,
          name: r.name,
          local: false,
          speaking: r.speaking,
          mic: r.mic,
          camera: r.camera,
        })),
      ],
    })
  }
}
