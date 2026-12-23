'use client'

import { useRouter } from 'next/navigation'
import { type ComponentType, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { HeroStageProps } from '@/components/3d/HeroStage'
import { HeroStatic } from '@/components/3d/HeroStatic'
import { loadMotionFeatures } from '@/lib/motion-loader'
import { afterLoad } from '@/lib/afterLoad'
import { titleHref, watchHref } from '@/lib/catalogue'
import type { HomeData } from '@/lib/home'
import { useOpenTitle } from '@/lib/hooks/useOpenTitle'
import { useWatchlist } from '@/lib/store/watchlist'

const HERO_REACTIONS = ['😮', '😂', '🔥', '😭', '👏'] as const

/** Focusable controls in the hero, in document order, to carry focus across the swap. */
const FOCUSABLE = 'a[href], button'

let interactive: Promise<ComponentType<HeroStageProps>> | null = null

function loadInteractiveHero() {
  interactive ??= Promise.all([import('./InteractiveHero'), loadMotionFeatures()]).then(
    ([mod]) => mod.InteractiveHero,
  )
  return interactive
}

// Start the download at `load` itself, from module code, rather than from the component's effect:
// under a slow CPU, hydration and React's effects run hundreds of milliseconds after `load`, and
// the hero's tilt must answer within 1 s of it (D-053). Still never before `load` (D-035).
if (typeof window !== 'undefined') {
  void afterLoad()
    .then(loadInteractiveHero)
    .catch(() => {
      interactive = null
    })
}

/**
 * Home's hero: static first paint, interactive after load (D-035). The server and the first
 * client render show HeroStatic, which needs neither Framer Motion nor the 3D kit. After the
 * page's `load` event, the interactive HeroStage and the animation features load together and
 * mount hidden over the static hero. Once every image in it is decoded, one commit removes the
 * static hero and shows the interactive one. Both render the same markup
 * (tests/hero-static.test.tsx), and a slide picked, a pause pressed or keyboard focus carries
 * over: nothing visibly changes except that tilt, parallax and rotation start.
 *
 * It also holds the watchlist subscription, so when the device watchlist loads after hydration
 * only the hero re-renders, not every row on Home (TBT, D-031).
 */
export function HomeHero({ hero }: { hero: HomeData['hero'] }) {
  const router = useRouter()
  const openTitle = useOpenTitle()
  const watchlist = useWatchlist((s) => s.items)
  const toggle = useWatchlist((s) => s.toggle)
  const idBySlug = useMemo(() => new Map(hero.map((h) => [h.item.seed.slug, h.id])), [hero])
  const items = useMemo(() => hero.map((h) => h.item), [hero])
  const [Interactive, setInteractive] = useState<ComponentType<HeroStageProps> | null>(null)
  // The interactive hero mounts hidden over the static one and is shown once its art is decoded.
  const [ready, setReady] = useState(false)
  const nextRef = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(0)
  const [userPaused, setUserPaused] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const focusIndex = useRef(-1)

  useEffect(() => {
    let live = true
    void afterLoad()
      .then(loadInteractiveHero)
      .then((component) => {
        if (!live) return
        setInteractive(() => component)
      })
      // Offline or a failed chunk: the static hero stays, fully usable, just without motion.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  // Interactive hero mounted (hidden): wait until every image in it can paint, then show it
  // and drop the static hero in one commit, carrying keyboard focus across.
  useEffect(() => {
    if (!Interactive || ready) return
    let live = true
    const images = [...(nextRef.current?.querySelectorAll('img') ?? [])]
    void Promise.all(images.map((img) => img.decode().catch(() => {}))).then(() => {
      if (!live) return
      const focusable = wrapRef.current?.querySelectorAll(FOCUSABLE) ?? []
      focusIndex.current = Array.prototype.indexOf.call(focusable, document.activeElement)
      setReady(true)
    })
    return () => {
      live = false
    }
  }, [Interactive, ready])

  useLayoutEffect(() => {
    if (!ready || focusIndex.current < 0) return
    const target = nextRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE)[focusIndex.current]
    target?.focus({ preventScroll: true })
    focusIndex.current = -1
  }, [ready])

  const idOf = (slug: string) => idBySlug.get(slug) ?? slug
  const common = {
    items,
    href: titleHref,
    onPlay: (seed: Parameters<typeof watchHref>[0]) => router.push(watchHref(seed)),
    onMoreInfo: (seed: { slug: string }) => openTitle(seed.slug, `hero-${seed.slug}`),
    onToggleList: (seed: { slug: string }) => toggle(idOf(seed.slug)),
    onWatchTogether: (seed: { slug: string }) => router.push(`/parties?start=${seed.slug}`),
    isInList: (seed: { slug: string }) => watchlist.some((e) => e.id === idOf(seed.slug)),
  }

  return (
    <div ref={wrapRef} className="relative">
      {ready ? null : (
        <HeroStatic
          {...common}
          index={index}
          userPaused={userPaused}
          onPick={setIndex}
          onTogglePause={() => setUserPaused((p) => !p)}
        />
      )}
      {Interactive ? (
        // Until ready: laid over the static hero, invisible and inert. Then the same element
        // becomes display: contents, so nothing inside it remounts and no image reloads.
        <div
          ref={nextRef}
          className={ready ? 'contents' : 'invisible absolute inset-x-0 top-0'}
          inert={!ready}
        >
          <Interactive
            {...common}
            reactions={HERO_REACTIONS}
            initialIndex={index}
            initialPaused={userPaused}
          />
        </div>
      ) : null}
    </div>
  )
}
