// Quality of experience per playback session (Increment 8, D-075): time to first frame,
// rebuffering, the bitrate actually played and errors, sent with heartbeats in numbered batches
// (a batch sent twice counts once) and stored for the Studio dashboard.
import type { QoeBatch, VideoCodec } from '@/lib/api/types'

const MAX_ERRORS_PER_BATCH = 20

export class QoeCollector {
  private seq = 0
  private startedAsking: number | null = null
  private startupMs: number | null = null
  private startHeight: number | null = null
  private maxHeight: number | null = null
  private codec: VideoCodec | null = null
  private played = 0
  private bits = 0
  private rebufferSec = 0
  private rebufferCount = 0
  private errors: QoeBatch['errors'] = []
  private playingSince: number | null = null
  private bitrate = 0
  private stalledSince: number | null = null
  private sentStartup = false

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The viewer (or autoplay) asked to play: startup time counts from here. */
  asked() {
    this.startedAsking ??= this.now()
  }

  setCodec(codec: VideoCodec | null) {
    this.codec = codec
  }

  /** The rendition now playing. */
  rendition(height: number | null, bitrate: number) {
    this.settle()
    this.bitrate = bitrate
    if (height) {
      this.startHeight ??= height
      this.maxHeight = Math.max(this.maxHeight ?? 0, height)
    }
  }

  playing() {
    const t = this.now()
    if (this.startupMs === null && this.startedAsking !== null) {
      this.startupMs = Math.round(t - this.startedAsking)
    }
    if (this.stalledSince !== null) {
      this.rebufferSec += (t - this.stalledSince) / 1000
      this.stalledSince = null
    }
    this.playingSince ??= t
  }

  /** Playback stopped to load more (not a seek, not before the first frame). */
  stalled() {
    this.settle()
    this.playingSince = null
    if (this.startupMs !== null && this.stalledSince === null) {
      this.stalledSince = this.now()
      this.rebufferCount += 1
    }
  }

  paused() {
    this.settle()
    this.playingSince = null
    this.stalledSince = null
  }

  error(at: number, code: string, fatal: boolean) {
    if (this.errors.length < MAX_ERRORS_PER_BATCH) {
      this.errors.push({
        at: Math.max(0, Math.round(at * 10) / 10),
        code: code.slice(0, 64),
        fatal,
      })
    }
  }

  private settle() {
    if (this.playingSince === null) return
    const t = this.now()
    const sec = (t - this.playingSince) / 1000
    this.played += sec
    this.bits += sec * this.bitrate
    this.playingSince = t
  }

  /** What happened since the last batch; null when nothing did. */
  take(): QoeBatch | null {
    this.settle()
    if (this.stalledSince !== null) {
      const t = this.now()
      this.rebufferSec += (t - this.stalledSince) / 1000
      this.stalledSince = t
    }
    const startup = !this.sentStartup && this.startupMs !== null
    if (!startup && this.played === 0 && this.rebufferSec === 0 && this.errors.length === 0) {
      return null
    }
    this.seq += 1
    const batch: QoeBatch = {
      seq: this.seq,
      codec: this.codec,
      startup_ms: startup ? this.startupMs : null,
      start_height: startup ? this.startHeight : null,
      max_height: this.maxHeight,
      played_sec: Math.round(this.played * 1000) / 1000,
      rebuffer_sec: Math.round(this.rebufferSec * 1000) / 1000,
      rebuffer_count: this.rebufferCount,
      bits: Math.round(this.bits),
      errors: this.errors,
    }
    if (startup) this.sentStartup = true
    this.played = 0
    this.bits = 0
    this.rebufferSec = 0
    this.rebufferCount = 0
    this.errors = []
    return batch
  }
}
