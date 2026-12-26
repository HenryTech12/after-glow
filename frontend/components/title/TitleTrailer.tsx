'use client'

import type Hls from 'hls.js'
import { useEffect, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { PlayerIcon } from '@/components/player/PlayerIcon'
import type { TitleDetail, Trailer } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useInView, usePageVisible } from '@/lib/hooks/useVisibility'
import { afterLoadIdle } from '@/lib/afterLoad'
import { hlsWorkerPath } from '@/lib/player/hlsWorker'
import { pickSource } from '@/lib/player/source'
import { rehydrateSettings, useSettings } from '@/lib/store/settings'
import { SectionHeading } from './SectionHeading'

/** One trailer plays at a time: starting one tells the others to pause. */
const TRAILER_EVENT = 'afterglow:trailer-play'

/**
 * A muted preview needs no quality menu or audio tracks, so where the browser plays HLS itself
 * (Safari, Chrome on Android and recent desktop Chrome) it does, and hls.js (~175 KB to download
 * and run) loads only where it cannot (D-060). The full player keeps hls.js for data modes.
 */
async function attach(video: HTMLVideoElement, trailer: Trailer, signal: AbortSignal) {
  const h264 = trailer.sources.find((s) => s.codec === 'h264') ?? trailer.sources[0]
  if (h264 && video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = h264.url
    return null
  }
  const source = await pickSource(trailer.sources)
  const { default: HlsClass } = await import('hls.js')
  if (signal.aborted || !HlsClass.isSupported()) return null
  const hls: Hls = new HlsClass({
    abrEwmaDefaultEstimate: 400_000,
    capLevelToPlayerSize: true,
    workerPath: hlsWorkerPath(HlsClass.version),
  })
  hls.loadSource(source.url)
  hls.attachMedia(video)
  return hls
}

/**
 * Trailer preview (spec 8.6): muted autoplay while on screen, only outside Data Saver and
 * reduced motion, and while "Autoplay previews" is on in Settings; otherwise it waits for Play. The artwork stays until the video plays.
 */
export function TitleTrailer({ title }: { title: TitleDetail }) {
  const trailer = title.trailer
  const boxRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const policy = useMotionPolicy()
  const inView = useInView(boxRef, '-20% 0px')
  // hls.js (~175 KB) downloads and starts only once the trailer is on screen, after the page
  // has loaded and gone idle: on a phone it sits just below the fold, and attaching it with the
  // page blocked the main thread during load (D-060). The artwork shows until it plays.
  const onScreen = useInView(boxRef)
  const [approached, setApproached] = useState(false)
  if (onScreen && !approached) setApproached(true)
  const pageVisible = usePageVisible()
  useEffect(rehydrateSettings, [])
  const previews = useSettings((s) => s.autoplayPreviews)
  const autoplay = previews && !policy.saver && !policy.reduced
  const [requested, setRequested] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(true)
  const [ended, setEnded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const wanted = (autoplay || requested) && (approached || requested) && !ended && !failed
  const loaded = useRef(false)

  // Attach once the trailer is first wanted; tear down on unmount.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !trailer || !wanted || loaded.current) return
    loaded.current = true
    const ac = new AbortController()
    let hls: Hls | null = null
    afterLoadIdle()
      .then(() => (ac.signal.aborted ? null : attach(video, trailer, ac.signal)))
      .then((h) => {
        // Torn down while attaching: drop the instance that would otherwise leak.
        if (ac.signal.aborted) return h?.destroy()
        hls = h
        setReady(true)
      })
      .catch(() => setFailed(true))
    return () => {
      ac.abort()
      hls?.destroy()
      loaded.current = false
      setReady(false)
    }
  }, [trailer, wanted])

  // Play while wanted and visible; pause otherwise.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !ready) return
    if (wanted && inView && pageVisible) {
      window.dispatchEvent(new CustomEvent(TRAILER_EVENT, { detail: title.id }))
      video.play().catch(() => {
        // Autoplay refused (e.g. a power-saving mode): fall back to the Play button.
        setRequested(false)
      })
    } else {
      video.pause()
    }
  }, [ready, wanted, inView, pageVisible, title.id])

  useEffect(() => {
    const onOther = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== title.id) videoRef.current?.pause()
    }
    window.addEventListener(TRAILER_EVENT, onOther)
    return () => window.removeEventListener(TRAILER_EVENT, onOther)
  }, [title.id])

  if (!trailer) return null

  const toggleMute = () => {
    const v = videoRef.current
    if (!v) return
    v.muted = !v.muted
    setMuted(v.muted)
  }

  return (
    <section aria-labelledby="trailer-heading" className="flex flex-col gap-2">
      <SectionHeading id="trailer-heading">Trailer</SectionHeading>
      <div
        ref={boxRef}
        className="bg-surface-2 relative aspect-video w-full max-w-2xl overflow-hidden rounded-[var(--radius-md)]"
      >
        <ArtImage
          seed={artSeed(title)}
          aspect="backdrop"
          sizes="(min-width: 768px) 42rem, 100vw"
          saver={policy.saver}
          decorative
          className={`absolute inset-0 size-full object-cover transition-opacity duration-(--dur-base) ${playing ? 'opacity-0' : 'opacity-100'}`}
        />
        <video
          ref={videoRef}
          muted
          playsInline
          preload="none"
          aria-label={`${title.title} trailer`}
          data-testid="trailer-video"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false)
            setEnded(true)
          }}
          className={`absolute inset-0 size-full object-cover transition-opacity duration-(--dur-base) ${playing ? 'opacity-100' : 'opacity-0'}`}
        />
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/70 to-transparent p-3">
          {playing ? (
            <button
              type="button"
              onClick={toggleMute}
              aria-pressed={!muted}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-black/60 px-4 text-sm font-medium backdrop-blur hover:bg-black/80"
            >
              <PlayerIcon name={muted ? 'mute' : 'volume'} className="size-5" />
              {muted ? 'Sound on' : 'Sound off'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEnded(false)
                setFailed(false)
                setRequested(true)
                const v = videoRef.current
                if (v && ended) v.currentTime = 0
                // Already attached (autoplay was refused): play straight from the click.
                if (v && ready) void v.play().catch(() => setFailed(true))
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-black/60 px-4 text-sm font-medium backdrop-blur hover:bg-black/80"
            >
              <PlayerIcon name={ended ? 'replay' : 'play'} className="size-5" />
              {ended ? 'Watch the trailer again' : 'Play trailer'}
            </button>
          )}
          <span className="text-text-2 text-xs">{trailer.duration_sec} s</span>
        </div>
        {failed && (
          <p role="status" className="absolute inset-x-0 top-3 text-center text-sm">
            The trailer could not load.
          </p>
        )}
      </div>
    </section>
  )
}
