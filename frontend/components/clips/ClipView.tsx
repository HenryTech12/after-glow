'use client'

import type Hls from 'hls.js'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { ApiError } from '@/lib/api/client'
import { clipsApi } from '@/lib/api/circles'
import type { Clip } from '@/lib/api/types'
import { BRAND_NAME } from '@/lib/brand'
import { artSeed } from '@/lib/catalogue'
import { attachStream } from '@/lib/player/attach'
import { formatClock } from '@/lib/player/time'

import { ShareButtons } from './ShareButtons'

/** A clip's public page (spec 8.12): 9:16, watermarked, looping, with a deep link to the title. */
export function ClipView({ id }: { id: string }) {
  const [clip, setClip] = useState<Clip | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [muted, setMuted] = useState(true)
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const ac = new AbortController()
    clipsApi
      .get(id, ac.signal)
      .then(setClip)
      .catch((err: unknown) => {
        if (!ac.signal.aborted)
          setError(err instanceof ApiError && err.status === 404 ? 'missing' : 'failed')
      })
    return () => ac.abort()
  }, [id])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !clip) return
    const ac = new AbortController()
    let hls: Hls | null = null
    void attachStream(video, clip.sources, ac.signal, { startPosition: clip.start_sec }).then(
      (h) => {
        hls = h
        video.currentTime = clip.start_sec
        void video.play().catch(() => undefined)
      },
    )
    // The excerpt loops: the real clip file holds only this range.
    const loop = () => {
      if (video.currentTime >= clip.end_sec || video.currentTime < clip.start_sec - 0.5) {
        video.currentTime = clip.start_sec
      }
    }
    video.addEventListener('timeupdate', loop)
    return () => {
      ac.abort()
      video.removeEventListener('timeupdate', loop)
      hls?.destroy()
    }
  }, [clip])

  if (error) {
    return (
      <div className="page-gutter flex flex-col items-center gap-4 py-24 text-center">
        <h1 className="font-display text-2xl font-bold">
          {error === 'missing' ? 'This clip is no longer here' : 'The clip did not load'}
        </h1>
        <Link
          href="/home"
          className="bg-accent inline-flex min-h-11 items-center rounded-full px-5 font-semibold"
        >
          Explore {BRAND_NAME}
        </Link>
      </div>
    )
  }
  if (!clip) {
    return (
      <div className="page-gutter grid place-items-center py-10" aria-busy="true">
        <div className="bg-surface aspect-[9/16] w-full max-w-xs animate-pulse rounded-3xl" />
      </div>
    )
  }
  return (
    <div className="page-gutter mx-auto flex max-w-4xl flex-col items-center gap-8 py-8 md:flex-row md:items-start">
      <div className="relative aspect-[9/16] w-full max-w-xs overflow-hidden rounded-3xl bg-black">
        <ArtImage
          seed={artSeed(clip.title)}
          aspect="poster"
          sizes="320px"
          decorative
          className="absolute inset-0 h-full w-full object-cover opacity-40 blur-md"
        />
        <video
          ref={videoRef}
          muted={muted}
          playsInline
          aria-label={`Clip from ${clip.title.title}`}
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent p-4"
        >
          <span className="text-xs font-light tracking-[0.38em] uppercase">{BRAND_NAME}</span>
        </div>
        <div className="absolute inset-x-0 bottom-0 flex items-end gap-2 bg-gradient-to-t from-black/80 to-transparent p-4">
          <p className="flex-1 text-sm font-semibold">{clip.title.title}</p>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="min-h-11 rounded-full bg-white/15 px-4 text-sm font-medium"
          >
            {muted ? 'Sound on' : 'Mute'}
          </button>
        </div>
      </div>
      <div className="flex flex-col gap-4">
        <p className="text-text-2 text-sm">
          Clip by {clip.by} · {formatClock(clip.start_sec)}–{formatClock(clip.end_sec)}
        </p>
        <h1 className="font-display text-3xl font-bold text-balance">
          {clip.caption || `A moment from ${clip.title.title}`}
        </h1>
        <Link
          href={`/title/${clip.title.slug}`}
          className="bg-accent hover:bg-accent-hover inline-flex min-h-12 items-center self-start rounded-full px-6 font-semibold"
        >
          Watch {clip.title.title} on {BRAND_NAME}
        </Link>
        <ShareButtons
          path={clip.share_path}
          text={clip.caption || `A moment from ${clip.title.title}`}
        />
      </div>
    </div>
  )
}
