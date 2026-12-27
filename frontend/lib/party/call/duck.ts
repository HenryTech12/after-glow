// The film gets quieter while someone in the call speaks (D-081): about 30 % down, eased in and
// out so it never jumps, and back up shortly after they stop. The viewer's own volume choice is
// kept: ducking scales whatever volume they set.
export const DUCK_FACTOR = 0.7
export const RELEASE_MS = 700
const STEP_MS = 30
const STEPS = 6

export class Ducker {
  private base: number
  private factor = 1
  private target = 1
  private timer: ReturnType<typeof setInterval> | null = null
  private release: ReturnType<typeof setTimeout> | null = null
  /** The volume this ducker last set; any other value came from the viewer. */
  private last: number
  private readonly onVolume = () => {
    if (Math.abs(this.video.volume - this.last) < 0.002) return
    // The viewer moved the volume: that is the new level to duck from.
    this.base = Math.min(1, this.video.volume / this.factor)
    this.last = this.video.volume
  }

  constructor(private readonly video: HTMLMediaElement) {
    this.base = video.volume
    this.last = video.volume
    video.addEventListener('volumechange', this.onVolume)
  }

  /** Someone is speaking (true) or the call went quiet (false). */
  speaking(on: boolean) {
    if (on) {
      if (this.release) clearTimeout(this.release)
      this.release = null
      this.ease(DUCK_FACTOR)
    } else if (this.target !== 1 && !this.release) {
      this.release = setTimeout(() => {
        this.release = null
        this.ease(1)
      }, RELEASE_MS)
    }
  }

  private ease(to: number) {
    if (to === this.target) return
    this.target = to
    if (this.timer) clearInterval(this.timer)
    const from = this.factor
    let step = 0
    this.timer = setInterval(() => {
      step++
      this.apply(from + ((to - from) * step) / STEPS)
      if (step >= STEPS && this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    }, STEP_MS)
  }

  private apply(factor: number) {
    this.factor = factor
    this.last = Math.min(1, Math.max(0, this.base * factor))
    this.video.volume = this.last
  }

  /** The film's volume before ducking (what the viewer chose). */
  get level(): number {
    return this.base
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    if (this.release) clearTimeout(this.release)
    this.video.removeEventListener('volumechange', this.onVolume)
    this.video.volume = this.base
  }
}
