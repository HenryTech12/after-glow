// Poster3D's hover actions, reaction meter and progress bar, apart from poster-parts so the
// static first-paint hero, which shows none of them, does not bundle them (D-035).

import type { ArtSeed } from '@/lib/art'
import type { Poster3DVariant } from '@/components/3d/poster-parts'

export function PosterExtras({
  seed,
  variant,
  reason,
  reasonId,
  showActions,
  onPlay,
  onToggleList,
  inList,
  reactionLevel,
  animateMeter,
  progress,
}: {
  seed: ArtSeed
  variant: Poster3DVariant
  reason?: string
  reasonId: string
  showActions: boolean
  onPlay?: (seed: ArtSeed) => void
  onToggleList?: (seed: ArtSeed) => void
  inList: boolean
  reactionLevel?: number
  animateMeter: boolean
  progress?: number
}) {
  return (
    <>
      {showActions ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col gap-2 rounded-b-[var(--radius-md)] bg-gradient-to-t from-black/95 via-black/80 to-transparent p-3 pt-10 opacity-0 transition-opacity duration-(--dur-base) group-focus-within/poster:opacity-100 group-hover/poster:opacity-100 [@media(pointer:coarse)]:hidden">
          <p
            aria-hidden="true"
            className="font-display text-text line-clamp-1 text-sm font-semibold"
          >
            {seed.title}
          </p>
          {reason ? (
            <p id={reasonId} className="text-text-2 line-clamp-1 text-xs">
              {reason}
            </p>
          ) : null}
          <div className="flex gap-2">
            {onPlay ? (
              <button
                type="button"
                onClick={() => onPlay(seed)}
                aria-label={`Play ${seed.title}`}
                className="bg-accent hover:bg-accent-hover text-text pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
                  <path d="M7 4.5v15l12.5-7.5z" />
                </svg>
                Play
              </button>
            ) : null}
            {onToggleList ? (
              <button
                type="button"
                onClick={() => onToggleList(seed)}
                aria-pressed={inList}
                className="text-text border-border-strong pointer-events-auto inline-flex size-11 items-center justify-center rounded-full border bg-black/60 hover:bg-black/80"
              >
                <span aria-hidden="true" className="text-lg leading-none">
                  {inList ? '✓' : '+'}
                </span>
                <span className="sr-only">
                  {inList ? `Remove ${seed.title} from My list` : `Add ${seed.title} to My list`}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {variant === 'moment' && reactionLevel !== undefined ? (
        <ReactionMeter level={reactionLevel} animate={animateMeter} />
      ) : null}

      {progress !== undefined && progress > 0 ? (
        <div
          role="progressbar"
          aria-label={`${seed.title} watched`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="absolute inset-x-3 bottom-2 z-20 h-1 overflow-hidden rounded-full bg-white/25 group-focus-within/poster:opacity-0 group-hover/poster:opacity-0"
        >
          <div
            className="bg-accent h-full rounded-full"
            style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }}
          />
        </div>
      ) : null}
    </>
  )
}

function ReactionMeter({ level, animate }: { level: number; animate: boolean }) {
  const pct = Math.round(Math.min(1, Math.max(0, level)) * 100)
  return (
    <div className="pointer-events-none absolute inset-x-3 top-10 z-20">
      <div
        role="meter"
        aria-label="Live reactions"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 overflow-hidden rounded-full bg-white/20"
      >
        <div
          className={`from-accent to-gold h-full rounded-full bg-gradient-to-r ${
            animate ? 'reaction-pulse' : ''
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}
