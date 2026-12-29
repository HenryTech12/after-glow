'use client'

import { useEffect, useRef, useState } from 'react'

import { billingApi } from '@/lib/api/billing'
import type { HouseAd } from '@/lib/api/types'

/**
 * A house pre-roll (D-111): a picture card of a few seconds before the film, never during it.
 * Skippable after `skip_after` seconds; it ends on its own after `seconds`. A free-tier start
 * from the beginning only, at most once every half hour (the API decides).
 */
export default function Preroll({ ad, onDone }: { ad: HouseAd; onDone: () => void }) {
  const [left, setLeft] = useState(ad.seconds)
  const finished = useRef(false)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  }, [onDone])

  useEffect(() => {
    void billingApi.adEvent(ad.token, 'impression')
    const started = Date.now()
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, ad.seconds - Math.floor((Date.now() - started) / 1000))
      setLeft(remaining)
      if (remaining === 0 && !finished.current) {
        finished.current = true
        window.clearInterval(timer)
        void billingApi.adEvent(ad.token, 'complete')
        done.current()
      }
    }, 250)
    return () => window.clearInterval(timer)
  }, [ad])

  const skip = () => {
    if (finished.current) return
    finished.current = true
    void billingApi.adEvent(ad.token, 'skip')
    done.current()
  }
  const canSkip = ad.seconds - left >= ad.skip_after
  const wide = ad.images['1280'] ?? Object.values(ad.images)[0]
  const narrow = ad.images['640'] ?? wide

  return (
    <div
      className="relative grid h-dvh place-items-center bg-black"
      role="dialog"
      aria-label={`Sponsored by ${ad.sponsor}`}
      data-testid="preroll"
    >
      {/* Already sized WebP from the media edge: nothing for next/image to do. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={narrow}
        srcSet={`${narrow} 640w, ${wide} 1280w`}
        sizes="100vw"
        alt={ad.headline || ad.sponsor}
        className="aspect-video max-h-full w-full object-contain"
      />
      <div className="absolute inset-x-0 top-0 flex items-center justify-between p-4 text-sm">
        <span className="rounded-full bg-black/70 px-3 py-1">
          Sponsored · {ad.sponsor} · {left}s
        </span>
      </div>
      <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-between gap-3 bg-gradient-to-t from-black/90 p-4">
        <div className="min-w-0">
          {ad.headline && <p className="font-semibold">{ad.headline}</p>}
          {ad.click_url ? (
            <a
              href={ad.click_url}
              target="_blank"
              rel="noopener noreferrer sponsored"
              onClick={() => void billingApi.adEvent(ad.token, 'click')}
              className="text-sm underline underline-offset-4"
            >
              Learn more
            </a>
          ) : (
            <a
              href="/premium"
              onClick={() => void billingApi.adEvent(ad.token, 'click')}
              className="text-sm underline underline-offset-4"
            >
              No ads with Premium
            </a>
          )}
        </div>
        <button
          type="button"
          onClick={skip}
          disabled={!canSkip}
          className="min-h-11 rounded-full bg-white/15 px-5 font-semibold disabled:opacity-60"
        >
          {canSkip ? 'Skip ad' : `Skip in ${ad.skip_after - (ad.seconds - left)}`}
        </button>
      </div>
    </div>
  )
}
