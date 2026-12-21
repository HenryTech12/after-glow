'use client'

import { type MotionValue, useMotionValue, useSpring, useTransform } from 'framer-motion'
import { type PointerEvent, useCallback, useEffect, useRef } from 'react'

export interface TiltOptions {
  /** Follow a mouse or pen pointer (fine pointers only). */
  pointer: boolean
  /** Follow the phone's orientation sensors (user opt-in). */
  device: boolean
  /** Element on screen and tab visible; sensors only run while active. */
  active: boolean
  maxRotateX?: number
  maxRotateY?: number
}

export interface Tilt {
  rotateX: MotionValue<number>
  rotateY: MotionValue<number>
  /** Glare position for the CSS variables --gx / --gy. */
  glareX: MotionValue<string>
  glareY: MotionValue<string>
  /** Rim light direction (deg), facing the light. */
  rimAngle: MotionValue<string>
  /** Shadow offset, opposite the tilt. */
  shadowX: MotionValue<number>
  shadowY: MotionValue<number>
  onPointerMove: (e: PointerEvent<HTMLElement>) => void
  /** Spring back to flat. */
  reset: () => void
}

const SPRING = { stiffness: 210, damping: 22, mass: 0.6 }
const clamp = (v: number) => Math.max(-0.5, Math.min(0.5, v))

/**
 * Pointer-reactive tilt (spec 5.1): rotateX up to ±8°, rotateY up to ±12°, driven by springs.
 * Pointer input is sampled once per animation frame; only transform values change.
 */
export function useTilt({
  pointer,
  device,
  active,
  maxRotateX = 8,
  maxRotateY = 12,
}: TiltOptions): Tilt {
  const px = useMotionValue(0)
  const py = useMotionValue(0)
  const sx = useSpring(px, SPRING)
  const sy = useSpring(py, SPRING)

  const rotateX = useTransform(sy, (v) => -v * 2 * maxRotateX)
  const rotateY = useTransform(sx, (v) => v * 2 * maxRotateY)
  const glareX = useTransform(sx, (v) => `${((v + 0.5) * 100).toFixed(1)}%`)
  const glareY = useTransform(sy, (v) => `${((v + 0.5) * 100).toFixed(1)}%`)
  const rimAngle = useTransform(
    [sx, sy] as MotionValue<number>[],
    ([x = 0, y = 0]: number[]) => `${((Math.atan2(y, x) * 180) / Math.PI + 90).toFixed(1)}deg`,
  )
  const shadowX = useTransform(sx, (v) => -v * 28)
  const shadowY = useTransform(sy, (v) => -v * 14)

  const frame = useRef(0)
  const pending = useRef<{ x: number; y: number } | null>(null)

  const schedule = useCallback(
    (x: number, y: number) => {
      pending.current = { x, y }
      if (frame.current) return
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        const next = pending.current
        if (!next) return
        px.set(next.x)
        py.set(next.y)
      })
    },
    [px, py],
  )

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (!pointer || e.pointerType === 'touch') return
      const rect = e.currentTarget.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      schedule(
        clamp((e.clientX - rect.left) / rect.width - 0.5),
        clamp((e.clientY - rect.top) / rect.height - 0.5),
      )
    },
    [pointer, schedule],
  )

  const reset = useCallback(() => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    pending.current = null
    px.set(0)
    py.set(0)
  }, [px, py])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  useEffect(() => {
    if (!pointer) reset()
  }, [pointer, reset])

  useEffect(() => {
    if (!device || !active) return
    const onOrientation = (e: DeviceOrientationEvent) => {
      if (e.gamma === null || e.beta === null) return
      // Phone held upright-ish at ~45° is neutral.
      schedule(clamp(e.gamma / 60), clamp((e.beta - 45) / 60))
    }
    window.addEventListener('deviceorientation', onOrientation)
    return () => {
      window.removeEventListener('deviceorientation', onOrientation)
      reset()
    }
  }, [device, active, schedule, reset])

  return { rotateX, rotateY, glareX, glareY, rimAngle, shadowX, shadowY, onPointerMove, reset }
}

/** iOS 13+ needs an explicit, user-initiated permission request for motion sensors. */
export async function requestOrientationPermission(): Promise<boolean> {
  const Ctor = (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent as
    { requestPermission?: () => Promise<'granted' | 'denied'> } | undefined
  if (!Ctor) return false
  if (typeof Ctor.requestPermission !== 'function') return true
  try {
    return (await Ctor.requestPermission()) === 'granted'
  } catch {
    return false
  }
}
