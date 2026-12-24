// Pointer-reactive tilt and hover lift for Poster3D (spec 5.1), loaded on demand (D-054).
//
// The card renders without Framer Motion. This module drives the card's existing elements
// with Framer's springs, outside React: rotateX up to ±8°, rotateY up to ±12°, a scale lift,
// the glare that follows the pointer, the rim light facing it and a shadow drifting opposite.
// Pointer input is sampled once per animation frame and only transform, opacity and CSS
// variables change, so nothing re-renders and nothing lays out.

import { type MotionValue, cancelFrame, frame, motionValue, springValue } from 'framer-motion'

export interface TiltElements {
  plane: HTMLElement
  shadow: HTMLElement
  glare: HTMLElement | null
  rim: HTMLElement | null
}

export interface PosterTilt {
  /** Pointer position over the card, each axis from -0.5 to 0.5. */
  point: (x: number, y: number) => void
  /** Lift (hover or focus) and, for fine pointers, the glare and rim light. */
  lift: (lifted: boolean, light: boolean) => void
  /** Spring back to flat. */
  reset: () => void
  /** Follow the phone's orientation sensors (user opt-in) until the returned function runs. */
  followDevice: () => () => void
  destroy: () => void
}

const TILT_SPRING = { stiffness: 210, damping: 22, mass: 0.6 }
const LIFT_SPRING = { stiffness: 260, damping: 24 }
const LIGHT_SPRING = { stiffness: 200, damping: 26 }
const MAX_X = 8
const MAX_Y = 12
const LIFT_SCALE = 1.06

export const clampTilt = (v: number) => Math.max(-0.5, Math.min(0.5, v))

/** The plane's transform; `none` at rest, as before the driver attached. */
export function planeTransform(x: number, y: number, scale: number): string {
  const rx = -y * 2 * MAX_X
  const ry = x * 2 * MAX_Y
  if (rx === 0 && ry === 0 && scale === 1) return 'none'
  return `rotateX(${rx}deg) rotateY(${ry}deg) scale(${scale})`
}

export function attachTilt(els: TiltElements): PosterTilt {
  const px = motionValue(0)
  const py = motionValue(0)
  const sx = springValue(px, TILT_SPRING)
  const sy = springValue(py, TILT_SPRING)
  const lift = motionValue(1)
  const scale = springValue(lift, LIFT_SPRING)
  const lightTarget = motionValue(0)
  const light = springValue(lightTarget, LIGHT_SPRING)

  const render = () => {
    const x = sx.get()
    const y = sy.get()
    els.plane.style.transform = planeTransform(x, y, scale.get())
    const dx = -x * 28
    const dy = -y * 14
    els.shadow.style.transform =
      dx === 0 && dy === 0 ? 'none' : `translateX(${dx}px) translateY(${dy}px)`
    const opacity = String(light.get())
    if (els.glare) {
      els.glare.style.setProperty('--gx', `${((x + 0.5) * 100).toFixed(1)}%`)
      els.glare.style.setProperty('--gy', `${((y + 0.5) * 100).toFixed(1)}%`)
      els.glare.style.opacity = opacity
    }
    if (els.rim) {
      els.rim.style.setProperty(
        '--rim',
        `${((Math.atan2(y, x) * 180) / Math.PI + 90).toFixed(1)}deg`,
      )
      els.rim.style.opacity = opacity
    }
  }
  // One write per frame, whichever springs moved.
  const schedule = () => frame.render(render, false, true)
  const values: MotionValue<number>[] = [sx, sy, scale, light]
  const unsubscribe = values.map((v) => v.on('change', schedule))

  let pending: { x: number; y: number } | null = null
  const sample = () => {
    if (!pending) return
    px.set(pending.x)
    py.set(pending.y)
    pending = null
  }
  const point = (x: number, y: number) => {
    pending = { x: clampTilt(x), y: clampTilt(y) }
    frame.read(sample)
  }
  const reset = () => {
    pending = null
    cancelFrame(sample)
    px.set(0)
    py.set(0)
  }

  return {
    point,
    lift: (lifted, withLight) => {
      lift.set(lifted ? LIFT_SCALE : 1)
      lightTarget.set(lifted && withLight ? 1 : 0)
    },
    reset,
    followDevice: () => {
      const onOrientation = (e: DeviceOrientationEvent) => {
        if (e.gamma === null || e.beta === null) return
        // A phone held upright at about 45° is neutral.
        point(e.gamma / 60, (e.beta - 45) / 60)
      }
      window.addEventListener('deviceorientation', onOrientation)
      return () => {
        window.removeEventListener('deviceorientation', onOrientation)
        reset()
      }
    },
    destroy: () => {
      cancelFrame(sample)
      cancelFrame(render)
      for (const off of unsubscribe) off()
      for (const v of [...values, px, py, lift, lightTarget]) v.destroy()
    },
  }
}
