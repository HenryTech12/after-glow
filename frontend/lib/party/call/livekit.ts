// The LiveKit call engine (D-081). Loaded only when someone opens the call.
//
// The film keeps bandwidth priority: video is simulcast at small sizes and capped bitrates;
// tiles receive the low layer (the pinned tile the middle one); tiles off screen or beyond the
// tile limit receive no video; and the room can pause every incoming video (Data Saver, or the
// film rebuffering). Voice uses Opus with DTX (no packets in silence) and RED (resilience on
// lossy mobile networks). Nothing here touches the film's player: if the call fails or drops,
// the film plays on.
import {
  type LocalTrackPublication,
  type Participant,
  type RemoteTrackPublication,
  DisconnectReason,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  VideoQuality,
} from 'livekit-client'

import type { CallToken } from '@/lib/api/types'

import {
  AUDIO_CAPTURE,
  type CallEngine,
  type CallPeer,
  type CallSnapshot,
  Store,
  type VideoBudget,
} from './engine'

/** Outgoing camera: two small simulcast layers, never more than ~450 kbit/s. */
const CAMERA_LAYERS = [VideoPresets.h180, VideoPresets.h360]
const CAMERA_MAX_BITRATE = 450_000
/** How long to wait for the server's camera permission to arrive on the connection. */
const PERMISSION_WAIT_MS = 4000
const PROTOCOL_CAMERA = 1

export class LiveKitEngine implements CallEngine {
  private readonly store = new Store()
  private room: Room | null = null
  private budget: VideoBudget = { visible: [], pinned: null, paused: false }

  constructor(private readonly names: Record<string, string>) {}

  snapshot(): CallSnapshot {
    return this.store.get()
  }

  subscribe(fn: () => void) {
    return this.store.subscribe(fn)
  }

  async join(ticket: CallToken, options: { mic: boolean; camera: boolean }) {
    this.store.set({ state: 'connecting', error: null })
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: AUDIO_CAPTURE,
      videoCaptureDefaults: { resolution: VideoPresets.h360.resolution, facingMode: 'user' },
      publishDefaults: {
        simulcast: true,
        videoSimulcastLayers: CAMERA_LAYERS,
        videoEncoding: { maxBitrate: CAMERA_MAX_BITRATE, maxFramerate: 24 },
        dtx: true,
        red: true,
        degradationPreference: 'maintain-framerate',
      },
    })
    this.room = room
    const refresh = () => this.refresh()
    room
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.TrackSubscribed, (track, pub) => {
        // Voices play through hidden audio elements (the film has its own).
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach()
          el.dataset.partyCall = ''
          document.body.appendChild(el)
        }
        this.applyBudgetTo(pub)
        refresh()
      })
      .on(RoomEvent.TrackPublished, (pub) => {
        this.applyBudgetTo(pub)
        refresh()
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) for (const el of track.detach()) el.remove()
        refresh()
      })
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.TrackMuted, (pub, p) => {
        // A muted mic we did not mute ourselves: the host did it.
        if (p.isLocal && pub.source === Track.Source.Microphone && this.store.get().mic) {
          this.store.set({ mutedByHost: true })
        }
        refresh()
      })
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.Reconnecting, () => this.store.set({ state: 'reconnecting' }))
      .on(RoomEvent.SignalReconnecting, () => this.store.set({ state: 'reconnecting' }))
      .on(RoomEvent.Reconnected, () => {
        this.store.set({ state: 'connected' })
        refresh()
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (this.room !== room) return
        const state =
          reason === DisconnectReason.PARTICIPANT_REMOVED
            ? 'removed'
            : reason === DisconnectReason.CLIENT_INITIATED
              ? 'left'
              : 'dropped'
        this.room = null
        for (const el of document.querySelectorAll('audio[data-party-call]')) el.remove()
        this.store.set({ state, peers: [], mic: false, camera: false })
      })
    try {
      await room.connect(ticket.url, ticket.token, { autoSubscribe: true })
    } catch (err) {
      this.room = null
      this.store.set({
        state: 'dropped',
        error: err instanceof Error ? err.message : 'Could not reach the call.',
      })
      throw err
    }
    // The person pressed Join: that gesture lets voices play.
    await room.startAudio().catch(() => undefined)
    this.store.set({ state: 'connected' })
    if (options.mic) await this.setMic(true)
    if (options.camera && ticket.can_video) await this.setCamera(true)
    this.refresh()
  }

  async setMic(on: boolean) {
    const room = this.room
    if (!room) return
    await room.localParticipant.setMicrophoneEnabled(on, AUDIO_CAPTURE)
    this.store.set({ mic: on, mutedByHost: false })
    this.refresh()
  }

  async setCamera(on: boolean) {
    const room = this.room
    if (!room) return
    if (on) await this.cameraPermission(room)
    await room.localParticipant.setCameraEnabled(on, { facingMode: this.store.get().facing })
    this.store.set({ camera: on })
    this.refresh()
  }

  async flipCamera() {
    const facing = this.store.get().facing === 'user' ? 'environment' : 'user'
    const track = this.cameraTrack()
    if (track) await track.restartTrack({ facingMode: facing })
    this.store.set({ facing })
  }

  setVideoBudget(budget: VideoBudget) {
    this.budget = budget
    const room = this.room
    if (!room) return
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(Track.Source.Camera)
      if (pub) this.applyBudgetTo(pub as RemoteTrackPublication)
    }
  }

  attach(peerId: string, el: HTMLVideoElement) {
    const room = this.room
    if (!room) return () => undefined
    const track =
      peerId === room.localParticipant.identity
        ? this.cameraTrack()
        : room.remoteParticipants.get(peerId)?.getTrackPublication(Track.Source.Camera)?.videoTrack
    if (!track) return () => undefined
    track.attach(el)
    return () => {
      track.detach(el)
    }
  }

  async leave() {
    const room = this.room
    this.room = null
    await room?.disconnect(true)
    this.store.set({ state: 'left', peers: [], mic: false, camera: false })
  }

  // ---- internals --------------------------------------------------------------------------

  private cameraTrack(): LocalVideoTrack | undefined {
    const pub: LocalTrackPublication | undefined = this.room?.localParticipant.getTrackPublication(
      Track.Source.Camera,
    )
    return pub?.track instanceof LocalVideoTrack ? pub.track : undefined
  }

  /** The API has claimed a camera slot and told LiveKit; wait for that to reach this client. */
  private async cameraPermission(room: Room) {
    const allowed = () =>
      // TrackSource.CAMERA in the LiveKit protocol (not re-exported by livekit-client).
      room.localParticipant.permissions?.canPublishSources?.includes(PROTOCOL_CAMERA) ?? false
    if (allowed()) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        room.off(RoomEvent.ParticipantPermissionsChanged, check)
        resolve()
      }
      const check = () => {
        if (allowed()) done()
      }
      const timer = setTimeout(done, PERMISSION_WAIT_MS)
      room.on(RoomEvent.ParticipantPermissionsChanged, check)
    })
  }

  private applyBudgetTo(pub: RemoteTrackPublication) {
    if (pub.kind !== Track.Kind.Video) return
    const owner = this.owner(pub)
    const show = !this.budget.paused && owner !== null && this.budget.visible.includes(owner)
    pub.setSubscribed(show)
    if (show) {
      pub.setVideoQuality(owner === this.budget.pinned ? VideoQuality.MEDIUM : VideoQuality.LOW)
    }
  }

  private owner(pub: RemoteTrackPublication): string | null {
    const room = this.room
    if (!room) return null
    for (const p of room.remoteParticipants.values()) {
      if (p.getTrackPublication(Track.Source.Camera) === pub) return p.identity
    }
    return null
  }

  private peer(p: Participant, local: boolean): CallPeer {
    return {
      id: p.identity,
      name: this.names[p.identity] ?? p.name ?? 'Guest',
      local,
      speaking: p.isSpeaking,
      mic: p.isMicrophoneEnabled,
      camera: p.isCameraEnabled,
    }
  }

  private refresh() {
    const room = this.room
    if (!room) return
    const peers = [
      this.peer(room.localParticipant, true),
      ...[...room.remoteParticipants.values()].map((p) => this.peer(p, false)),
    ]
    this.store.set({
      peers,
      mic: room.localParticipant.isMicrophoneEnabled,
      camera: room.localParticipant.isCameraEnabled,
    })
  }
}
