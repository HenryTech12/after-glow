// What the player reports about quality of experience (D-075), kept on the first load as a small
// queue (D-078). Every event is stamped when it happens; the collector that turns them into
// batches (./qoe) loads after the page has, and replays the queue with the original times, so
// startup time, rebuffering and the bitrate played come out exactly as if it had been there
// from the start.
import type { QoeBatch, VideoCodec } from '@/lib/api/types'
import { afterLoadIdle } from '@/lib/afterLoad'

import type { QoeCollector } from './qoe'

type Event =
  | ['asked']
  | ['playing']
  | ['stalled']
  | ['paused']
  | ['setCodec', VideoCodec | null]
  | ['rendition', number | null, number]
  | ['error', number, string, boolean]

/** Events kept while the collector loads; far more than a page records before `load`. */
const MAX_QUEUED = 500

export class QoeRecorder {
  private queue: [Event, number][] = []
  private collector: QoeCollector | null = null
  private clock = 0

  constructor(
    private readonly now: () => number = () => performance.now(),
    load: () => Promise<typeof import('./qoe')> = () => afterLoadIdle().then(() => import('./qoe')),
  ) {
    void load()
      .then(({ QoeCollector }) => {
        this.collector = new QoeCollector(() => this.clock)
        this.replay()
      })
      .catch(() => undefined)
  }

  asked() {
    this.record(['asked'])
  }
  playing() {
    this.record(['playing'])
  }
  stalled() {
    this.record(['stalled'])
  }
  paused() {
    this.record(['paused'])
  }
  setCodec(codec: VideoCodec | null) {
    this.record(['setCodec', codec])
  }
  rendition(height: number | null, bitrate: number) {
    this.record(['rendition', height, bitrate])
  }
  error(at: number, code: string, fatal: boolean) {
    this.record(['error', at, code, fatal])
  }

  /** What happened since the last batch; null when nothing did, or the collector is not in yet
   *  (its events stay queued for the next batch). */
  take(): QoeBatch | null {
    if (!this.collector) return null
    this.clock = this.now()
    return this.collector.take()
  }

  private record(event: Event) {
    if (this.collector) {
      this.clock = this.now()
      apply(this.collector, event)
    } else if (this.queue.length < MAX_QUEUED) {
      this.queue.push([event, this.now()])
    }
  }

  private replay() {
    const collector = this.collector
    if (!collector) return
    for (const [event, at] of this.queue) {
      this.clock = at
      apply(collector, event)
    }
    this.queue = []
  }
}

function apply(c: QoeCollector, e: Event) {
  switch (e[0]) {
    case 'asked':
      return c.asked()
    case 'playing':
      return c.playing()
    case 'stalled':
      return c.stalled()
    case 'paused':
      return c.paused()
    case 'setCodec':
      return c.setCodec(e[1])
    case 'rendition':
      return c.rendition(e[1], e[2])
    case 'error':
      return c.error(e[1], e[2], e[3])
  }
}
