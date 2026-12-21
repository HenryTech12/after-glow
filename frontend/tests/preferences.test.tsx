import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { usePreferences } from '@/lib/store/preferences'

import { setMedia } from './utils/browser'

const KEY = 'afterglow:preferences'

beforeEach(() => {
  usePreferences.setState({ dataMode: 'auto', reduceMotion: false, deviceTilt: false })
})

describe('preferences store', () => {
  it('restores valid saved preferences', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: { dataMode: 'saver', reduceMotion: true, deviceTilt: true },
        version: 1,
      }),
    )
    await usePreferences.persist.rehydrate()
    const s = usePreferences.getState()
    expect(s.dataMode).toBe('saver')
    expect(s.reduceMotion).toBe(true)
    expect(s.deviceTilt).toBe(true)
  })

  it('ignores tampered or unknown values', async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: { dataMode: 'ultra', reduceMotion: 'yes', deviceTilt: 1 },
        version: 1,
      }),
    )
    await usePreferences.persist.rehydrate()
    const s = usePreferences.getState()
    expect(s.dataMode).toBe('auto')
    expect(s.reduceMotion).toBe(false)
    expect(s.deviceTilt).toBe(false)
  })

  it('persists changes', () => {
    act(() => usePreferences.getState().setDataMode('high'))
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}').state.dataMode).toBe('high')
  })
})

describe('useMotionPolicy', () => {
  it('allows pointer tilt on a fine pointer with motion allowed', () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    const { result } = renderHook(() => useMotionPolicy())
    expect(result.current).toMatchObject({ reduced: false, saver: false, pointerTilt: true })
  })

  it('honours the operating system reduced-motion setting', () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    setMedia('(prefers-reduced-motion: reduce)', true)
    const { result } = renderHook(() => useMotionPolicy())
    expect(result.current).toMatchObject({ reduced: true, pointerTilt: false })
  })

  it('treats Data Saver as reduced motion', () => {
    setMedia('(hover: hover) and (pointer: fine)', true)
    act(() => usePreferences.getState().setDataMode('saver'))
    const { result } = renderHook(() => useMotionPolicy())
    expect(result.current).toMatchObject({ saver: true, reduced: true, pointerTilt: false })
  })

  it('follows the browser Data Saver hint in Auto mode only', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: Object.assign(new EventTarget(), { saveData: true }),
    })
    try {
      const auto = renderHook(() => useMotionPolicy())
      expect(auto.result.current.saver).toBe(true)
      act(() => usePreferences.getState().setDataMode('high'))
      expect(auto.result.current.saver).toBe(false)
    } finally {
      Reflect.deleteProperty(navigator, 'connection')
    }
  })

  it('enables device tilt only on touch devices that opted in', () => {
    setMedia('(pointer: coarse)', true)
    const { result } = renderHook(() => useMotionPolicy())
    expect(result.current.deviceTilt).toBe(false)
    act(() => usePreferences.getState().setDeviceTilt(true))
    expect(result.current).toMatchObject({ touch: true, deviceTilt: true })
  })
})
