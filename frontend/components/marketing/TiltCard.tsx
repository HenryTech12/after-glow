'use client'

import Link from 'next/link'
import { type ReactNode, useRef } from 'react'

import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

/** A feature panel that tilts toward the pointer (spec 5.4); flat on touch and reduced motion. */
export function TiltCard({
  href,
  title,
  children,
  icon,
}: {
  href: string
  title: string
  children: ReactNode
  icon: ReactNode
}) {
  const ref = useRef<HTMLAnchorElement>(null)
  const frame = useRef(0)
  const { pointerTilt } = useMotionPolicy()
  const set = (rx: number, ry: number, gx = 50, gy = 50) => {
    const el = ref.current
    if (!el) return
    el.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`
    el.style.setProperty('--gx', `${gx}%`)
    el.style.setProperty('--gy', `${gy}%`)
  }
  return (
    <Link
      ref={ref}
      href={href}
      onPointerMove={(e) => {
        if (!pointerTilt || e.pointerType !== 'mouse') return
        const r = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - r.left) / r.width
        const y = (e.clientY - r.top) / r.height
        cancelAnimationFrame(frame.current)
        frame.current = requestAnimationFrame(() =>
          set((0.5 - y) * 10, (x - 0.5) * 14, x * 100, y * 100),
        )
      }}
      onPointerLeave={() => {
        cancelAnimationFrame(frame.current)
        set(0, 0)
      }}
      className="bg-surface border-border group relative flex flex-col gap-3 overflow-hidden rounded-3xl border p-6 transition-transform duration-200 ease-out"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity group-hover:opacity-100"
        style={{
          background:
            'radial-gradient(circle at var(--gx,50%) var(--gy,50%), rgba(212,175,117,0.14), transparent 60%)',
        }}
      />
      <span aria-hidden="true" className="text-gold-text text-2xl">
        {icon}
      </span>
      <h3 className="font-display text-xl font-bold">{title}</h3>
      <p className="text-text-2">{children}</p>
    </Link>
  )
}
