'use client'

import { lazy, Suspense, useCallback, useRef, useState } from 'react'

import { FEATURES } from '@/lib/features'

import { PlayerIcon } from './PlayerIcon'

const CirclePanel = lazy(() =>
  import('@/components/circles/CirclePanel').then((m) => ({ default: m.CirclePanel })),
)
// Food ordering (P5): only this lazy import is on /watch; the button, pill and sheet load later.
const FoodLauncher = lazy(() => import('@/components/food/FoodLauncher'))
const ClipPanel = lazy(() =>
  import('@/components/clips/ClipPanel').then((m) => ({ default: m.ClipPanel })),
)

type Open = 'circle' | 'clip' | null

/**
 * The player's social layer: the Movie Circle button with its live count, the Clip button
 * (when the title allows clips), their side panels, and floating reactions. Panels load on
 * first open.
 */
export function usePlayerSocial({
  titleId,
  titleSlug,
  episodeId,
  clipsAllowed,
}: {
  titleId: string
  titleSlug: string
  episodeId: string | null
  clipsAllowed: boolean
}) {
  const [open, setOpen] = useState<Open>(null)
  const [viewers, setViewers] = useState<number | null>(null)
  const [floating, setFloating] = useState<{ id: number; emoji: string; left: number }[]>([])
  const video = useRef<HTMLVideoElement | null>(null)
  const onVideoElement = useCallback((v: HTMLVideoElement | null) => {
    video.current = v
  }, [])

  const onReaction = useCallback((emoji: string) => {
    const id = Date.now() + Math.random()
    setFloating((f) => [...f.slice(-12), { id, emoji, left: 8 + Math.random() * 60 }])
    setTimeout(() => setFloating((f) => f.filter((x) => x.id !== id)), 2600)
  }, [])

  const controls = () => (
    <>
      <button
        type="button"
        aria-label={viewers ? `Movie Circle, ${viewers} here now` : 'Movie Circle'}
        title="Movie Circle"
        aria-expanded={open === 'circle'}
        onClick={() => setOpen((o) => (o === 'circle' ? null : 'circle'))}
        className="focus-visible:outline-accent inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold hover:bg-white/15"
      >
        <PlayerIcon name="circle" className="size-5" />
        <span className="hidden sm:inline">Circle</span>
        {viewers !== null && <span className="text-text-2 text-xs tabular-nums">{viewers}</span>}
      </button>
      {FEATURES.food && (
        <Suspense fallback={null}>
          <FoodLauncher titleId={titleId} onOpen={() => video.current?.pause()} />
        </Suspense>
      )}
      {FEATURES.clips && clipsAllowed && (
        <button
          type="button"
          aria-label="Clip"
          title="Clip"
          aria-expanded={open === 'clip'}
          onClick={() => setOpen((o) => (o === 'clip' ? null : 'clip'))}
          className="focus-visible:outline-accent inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold hover:bg-white/15"
        >
          <PlayerIcon name="clip" className="size-5" />
          <span className="hidden sm:inline">Clip</span>
        </button>
      )}
    </>
  )

  const overlay = (current: number, duration: number, seek: (t: number) => void) => (
    <>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        {floating.map((r) => (
          <span
            key={r.id}
            className="party-float absolute bottom-28 text-3xl"
            style={{ left: `${r.left}%` }}
          >
            {r.emoji}
          </span>
        ))}
      </div>
      {open && (
        <div className="bg-surface/95 border-border absolute inset-y-0 right-0 z-10 flex w-full max-w-sm cursor-auto flex-col border-l backdrop-blur select-text sm:w-96">
          <Suspense
            fallback={
              <div aria-busy="true" className="bg-surface-2 m-4 h-40 animate-pulse rounded-2xl" />
            }
          >
            {open === 'circle' ? (
              <CirclePanel
                titleId={titleId}
                episodeId={episodeId}
                position={current}
                duration={duration}
                onSeek={seek}
                onReaction={onReaction}
                onViewers={setViewers}
                onClose={() => setOpen(null)}
              />
            ) : (
              <ClipPanel
                titleId={titleId}
                titleSlug={titleSlug}
                episodeId={episodeId}
                position={current}
                duration={duration}
                onClose={() => setOpen(null)}
              />
            )}
          </Suspense>
        </div>
      )}
    </>
  )

  return { controls, overlay, onVideoElement }
}
