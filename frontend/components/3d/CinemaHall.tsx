'use client'

import dynamic from 'next/dynamic'
import { type ReactNode, useRef, useState } from 'react'

import { rngFor } from '@/lib/art/meta'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'
import { useWebGLCapable } from '@/lib/hooks/useWebGLCapable'
import { useActive } from '@/lib/hooks/useVisibility'

const CinemaHallGL = dynamic(() => import('@/components/3d/CinemaHallGL'), {
  ssr: false,
  loading: () => null,
})

const ROWS = 6
const REACTIONS = ['😂', '😱', '😭', '🔥', '👏', '❤️']

export interface CinemaHallProps {
  /** Headline and calls to action, drawn flat above the scene. */
  children?: ReactNode
  /** Artwork projected on the screen (decorative), e.g. a backdrop rendition URL. */
  screenImage?: string
  /** Try the WebGL hall on capable devices. */
  allow3D?: boolean
  className?: string
}

/**
 * Landing cinema hall (spec 5.4): red velvet rows in perspective, a flickering projector beam
 * with dust, and rising reactions. CSS everywhere; WebGL on capable devices once loaded.
 */
export function CinemaHall({
  children,
  screenImage,
  allow3D = true,
  className = '',
}: CinemaHallProps) {
  const ref = useRef<HTMLDivElement>(null)
  const active = useActive(ref)
  const { reduced } = useMotionPolicy()
  const capable = useWebGLCapable()
  const [glReady, setGlReady] = useState(false)
  const use3D = allow3D && capable
  const running = active && !reduced

  return (
    <div
      ref={ref}
      data-testid="cinema-hall"
      data-running={running ? 'true' : 'false'}
      data-mode={use3D && glReady ? 'webgl' : 'css'}
      className={`hall-root relative isolate overflow-hidden ${className}`}
    >
      <div
        aria-hidden="true"
        className={`absolute inset-0 -z-10 ${use3D && glReady ? 'invisible' : ''}`}
      >
        <CssHall running={running} screenImage={screenImage} />
      </div>
      {use3D ? (
        <div aria-hidden="true" className="absolute inset-0 -z-10">
          <CinemaHallGL
            running={running}
            screenImage={screenImage}
            onReady={() => setGlReady(true)}
          />
        </div>
      ) : null}
      {running ? <HallReactions /> : null}
      <div className="from-bg absolute inset-x-0 bottom-0 -z-[5] h-1/3 bg-gradient-to-t to-transparent" />
      <div className="relative">{children}</div>
    </div>
  )
}

function CssHall({ running, screenImage }: { running: boolean; screenImage?: string }) {
  const rng = rngFor('hall', 'dust')
  const dust = Array.from({ length: 26 }, (_, i) => ({
    id: i,
    left: `${(38 + rng() * 24).toFixed(1)}%`,
    top: `${(8 + rng() * 40).toFixed(1)}%`,
    delay: `${(-rng() * 10).toFixed(2)}s`,
    size: 1 + rng() * 2,
  }))
  return (
    <div className="hall-css absolute inset-0 bg-[radial-gradient(ellipse_at_50%_20%,#2a0b10_0%,#120607_45%,var(--bg)_80%)]">
      <div className="hall-screen absolute top-[10%] left-1/2 h-[30%] w-[64%] -translate-x-1/2 overflow-hidden rounded-[4px]">
        {screenImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={screenImage} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : null}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,transparent_40%,rgb(0_0_0/0.35))]" />
      </div>
      <div className={`hall-beam absolute inset-0 ${running ? '' : 'hall-paused'}`} />
      {running
        ? dust.map((d) => (
            <span
              key={d.id}
              className="hall-dust absolute rounded-full"
              style={{
                left: d.left,
                top: d.top,
                width: d.size,
                height: d.size,
                animationDelay: d.delay,
              }}
            />
          ))
        : null}
      <div
        className="absolute inset-x-0 bottom-0 h-[58%]"
        style={{ perspective: 700, perspectiveOrigin: '50% 0%' }}
      >
        {Array.from({ length: ROWS }, (_, row) => {
          const depth = ROWS - 1 - row
          return (
            <div
              key={row}
              className="absolute inset-x-[-20%] flex justify-center gap-[0.6%]"
              style={{
                bottom: `${-4 + row * 0}%`,
                transform: `translateZ(${-depth * 160}px) translateY(${-depth * 30}px)`,
                filter: `brightness(${1 - depth * 0.12})`,
              }}
            >
              {Array.from({ length: 16 + (row % 2) }, (_, seat) => (
                <span key={seat} className="hall-seat block h-[5.5rem] w-[5%] shrink-0" />
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function HallReactions() {
  const rng = rngFor('hall', 'reactions')
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-[4]">
      {Array.from({ length: 10 }, (_, i) => (
        <span
          key={i}
          className="rising-reaction absolute bottom-[10%] text-xl sm:text-2xl"
          style={{
            left: `${(8 + rng() * 84).toFixed(1)}%`,
            animationDelay: `${(i * 1.1 + rng()).toFixed(2)}s`,
          }}
        >
          {REACTIONS[i % REACTIONS.length]}
        </span>
      ))}
    </div>
  )
}
