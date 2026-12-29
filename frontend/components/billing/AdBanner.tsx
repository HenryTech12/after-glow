'use client'

import { useEffect, useRef, useState } from 'react'

import { billingApi } from '@/lib/api/billing'
import type { HouseAd } from '@/lib/api/types'

/**
 * The free tier's poster banner (D-111): our own house and sponsor slots, never for Premium or
 * kids profiles (the API answers null). Counted when half of it has been on screen.
 */
export default function AdBanner({ slot }: { slot: 'title' | 'home' }) {
  const [ad, setAd] = useState<HouseAd | null>(null)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    let live = true
    billingApi.banner(slot).then(
      (a) => live && setAd(a),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [slot])

  useEffect(() => {
    const el = ref.current
    if (!ad || !el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void billingApi.adEvent(ad.token, 'impression')
          io.disconnect()
        }
      },
      { threshold: 0.5 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [ad])

  if (!ad) return null
  const wide = ad.images['1200'] ?? Object.values(ad.images)[0]
  const narrow = ad.images['600'] ?? wide
  const picture = (
    // Already sized WebP from the media edge (D-111): nothing for next/image to do.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={narrow}
      srcSet={`${narrow} 600w, ${wide} 1200w`}
      sizes="(min-width: 768px) 768px, 100vw"
      alt={ad.headline || `${ad.sponsor}`}
      width={1200}
      height={400}
      loading="lazy"
      className="aspect-[3/1] w-full rounded-2xl object-cover"
    />
  )
  return (
    <aside ref={ref} aria-label="Sponsored" className="flex flex-col gap-1" data-testid="ad-banner">
      <p className="text-muted text-xs">Sponsored · {ad.sponsor}</p>
      {ad.click_url ? (
        <a
          href={ad.click_url}
          target="_blank"
          rel="noopener noreferrer sponsored"
          onClick={() => void billingApi.adEvent(ad.token, 'click')}
        >
          {picture}
        </a>
      ) : (
        <a href="/premium" onClick={() => void billingApi.adEvent(ad.token, 'click')}>
          {picture}
        </a>
      )}
      {ad.headline && <p className="text-text-2 text-sm">{ad.headline}</p>}
    </aside>
  )
}
