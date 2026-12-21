'use client'

import dynamic from 'next/dynamic'
import { useRef, useState } from 'react'

import { Orb, type OrbProps } from '@/components/3d/Orb'
import { useWebGLCapable } from '@/lib/hooks/useMotionPolicy'
import { useActive } from '@/lib/hooks/useVisibility'

const OrbGL = dynamic(() => import('@/components/3d/OrbGL'), {
  ssr: false,
  loading: () => null,
})

/**
 * The orb, upgraded to the WebGL shader version on capable devices (spec 5.5). Everyone else,
 * and every device until the WebGL chunk arrives, sees the CSS orb with the same look.
 * Waveforms are always drawn in CSS around either version.
 */
export function LazyOrb({ allow3D = true, ...props }: OrbProps & { allow3D?: boolean }) {
  const capable = useWebGLCapable()
  const ref = useRef<HTMLDivElement>(null)
  const active = useActive(ref)
  const size = props.size ?? 160
  const use3D = allow3D && capable
  const [ready, setReady] = useState(false)
  const hideCss = use3D && ready

  return (
    <div ref={ref} className="relative inline-grid place-items-center">
      <Orb
        {...props}
        className={`${props.className ?? ''} ${hideCss ? '[&_.orb-sphere]:invisible' : ''}`}
      />
      {use3D ? (
        <div
          className="pointer-events-none absolute inset-0 grid place-items-center"
          aria-hidden="true"
        >
          <OrbGL
            size={size}
            state={props.state ?? 'idle'}
            running={active}
            onReady={() => setReady(true)}
          />
        </div>
      ) : null}
    </div>
  )
}
