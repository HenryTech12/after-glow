'use client'

import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react'

import type { ThumbnailSprite } from '@/lib/api/types'
import { formatClock, spokenClock } from '@/lib/player/time'

interface SeekBarProps {
  current: number
  duration: number
  /** End of the buffered range that contains the playhead. */
  buffered: number
  /** Scrub previews; null when the cut has none. */
  thumbnails: ThumbnailSprite | null
  /** Intro and recap ranges, drawn as faint marks on the track. */
  marks: [number, number][]
  onSeek: (time: number) => void
  /** Scrubbing started or ended: the controls stay up while it lasts. */
  onScrub: (active: boolean) => void
}

/** Sprite cell for a time: the thumbnail at or before it. */
export function spriteCell(sprite: ThumbnailSprite, time: number) {
  const index = Math.min(sprite.count - 1, Math.max(0, Math.floor(time / sprite.interval_sec)))
  // Long films spread their tiles over several sheets of columns x rows.
  const perSheet = sprite.rows ? sprite.columns * sprite.rows : Number.POSITIVE_INFINITY
  const sheet = Math.floor(index / perSheet)
  const at = index - sheet * (Number.isFinite(perSheet) ? perSheet : 0)
  return {
    url: sprite.sheets?.[sheet] ?? sprite.url,
    x: -(at % sprite.columns) * sprite.width,
    y: -Math.floor(at / sprite.columns) * sprite.height,
  }
}

/**
 * Seek bar: a native-semantics slider (arrow keys ±5 s, Page keys ±60 s, Home/End) with the
 * buffered range, intro/recap marks and a thumbnail preview on hover or while scrubbing.
 */
export function SeekBar({
  current,
  duration,
  buffered,
  thumbnails,
  marks,
  onSeek,
  onScrub,
}: SeekBarProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const total = duration > 0 ? duration : 0
  const pct = (t: number) => (total > 0 ? Math.min(100, Math.max(0, (t / total) * 100)) : 0)

  const timeAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return 0
    return Math.min(total, Math.max(0, ((clientX - rect.left) / rect.width) * total))
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || total === 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setScrubbing(true)
    onScrub(true)
    const t = timeAt(e.clientX)
    setPreview(t)
    onSeek(t)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (total === 0) return
    const t = timeAt(e.clientX)
    if (scrubbing) onSeek(t)
    if (scrubbing || e.pointerType === 'mouse') setPreview(t)
  }
  const endScrub = () => {
    if (scrubbing) onScrub(false)
    setScrubbing(false)
    setPreview(null)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, number> = {
      ArrowLeft: -5,
      ArrowDown: -5,
      ArrowRight: 5,
      ArrowUp: 5,
      PageDown: -60,
      PageUp: 60,
    }
    let next: number | null = null
    if (e.key in step) next = current + (step[e.key] ?? 0)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = total
    if (next === null) return
    e.preventDefault()
    e.stopPropagation()
    onSeek(Math.min(total, Math.max(0, next)))
  }

  const cell = preview !== null && thumbnails ? spriteCell(thumbnails, preview) : null

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(current)}
      aria-valuetext={`${spokenClock(current)} of ${spokenClock(total)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endScrub}
      onPointerCancel={endScrub}
      onPointerLeave={() => {
        if (!scrubbing) setPreview(null)
      }}
      onKeyDown={onKeyDown}
      className="group/seek focus-visible:outline-accent relative flex h-8 cursor-pointer touch-none items-center rounded-full outline-offset-2"
    >
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/25 transition-[height] duration-(--dur-fast) group-hover/seek:h-1.5 group-focus-visible/seek:h-1.5">
        <div
          className="absolute inset-y-0 left-0 bg-white/40"
          style={{ width: `${pct(buffered)}%` }}
          data-testid="seek-buffered"
        />
        {marks.map(([a, b]) => (
          <div
            key={`${a}-${b}`}
            aria-hidden="true"
            className="bg-gold/50 absolute inset-y-0"
            style={{ left: `${pct(a)}%`, width: `${pct(b) - pct(a)}%` }}
          />
        ))}
        <div
          className="bg-accent absolute inset-y-0 left-0"
          style={{ width: `${pct(current)}%` }}
        />
      </div>
      <div
        aria-hidden="true"
        className="bg-accent pointer-events-none absolute size-3.5 -translate-x-1/2 rounded-full shadow transition-transform duration-(--dur-fast) group-hover/seek:scale-125"
        style={{ left: `${pct(current)}%` }}
      />
      {preview !== null && cell && thumbnails && (
        <div
          aria-hidden="true"
          data-testid="seek-preview"
          className="border-border pointer-events-none absolute bottom-9 flex -translate-x-1/2 flex-col items-center gap-1"
          style={{
            left: `clamp(${thumbnails.width / 2}px, ${pct(preview)}%, calc(100% - ${thumbnails.width / 2}px))`,
          }}
        >
          <div
            className="rounded-md border border-white/20 bg-black shadow-lg"
            style={{
              width: thumbnails.width,
              height: thumbnails.height,
              backgroundImage: `url(${cell.url})`,
              backgroundPosition: `${cell.x}px ${cell.y}px`,
            }}
          />
          <span className="rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium tabular-nums">
            {formatClock(preview)}
          </span>
        </div>
      )}
    </div>
  )
}
