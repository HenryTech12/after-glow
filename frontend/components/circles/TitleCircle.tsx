'use client'

import { useEffect, useState } from 'react'

import type { TitleDetail } from '@/lib/api/types'
import { watchHref } from '@/lib/catalogue'
import { progressFor, rehydrateProgress, useProgress } from '@/lib/store/progress'

import { CirclePanel } from './CirclePanel'

/**
 * The title page's view of its Movie Circle: comments up to where this viewer has watched, so
 * the page never spoils what is ahead. Timestamps open the player at that moment.
 */
export default function TitleCircle({ title }: { title: TitleDetail }) {
  useEffect(rehydrateProgress, [])
  const entries = useProgress((s) => s.entries)
  const saved = progressFor(entries, title.id, null)
  const position = saved?.position_sec ?? 0
  const duration = saved?.duration_sec ?? 0
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <section aria-labelledby="circle-heading" className="flex flex-col gap-2">
        <h3 id="circle-heading" className="text-text text-base font-semibold">
          Movie Circle
        </h3>
        <p className="text-text-2 text-sm">
          {position > 0
            ? 'See what people said up to where you stopped. Nothing after that is shown.'
            : 'Comments appear as you reach each moment, so nothing is spoiled. Start watching to join in.'}
        </p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="border-border self-start rounded-full border px-5 py-2.5 text-sm font-medium hover:bg-white/10"
        >
          Open the circle
        </button>
      </section>
    )
  }
  return (
    <div className="bg-surface rounded-3xl">
      <CirclePanel
        titleId={title.id}
        episodeId={null}
        position={position}
        duration={duration}
        seekHref={(t) => `${watchHref(title)}?t=${Math.floor(t)}`}
        onClose={() => setOpen(false)}
        compact
      />
    </div>
  )
}
