'use client'

import { AnimatePresence, m } from 'framer-motion'
import { type ReactNode, useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

import { ArtImage } from '@/components/art/ArtImage'
import type { ArtSeed } from '@/lib/art'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

export interface DetailModalProps {
  /** The title shown; null closes the modal. */
  seed: ArtSeed | null
  /** Same id as the card it opened from, so the artwork morphs between them. */
  layoutId?: string
  onClose: () => void
  /** Body under the artwork (metadata, synopsis, actions). */
  children?: ReactNode
}

const noopSubscribe = () => () => {}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 2D detail dialog that the 3D card morphs into (spec 5.3). Escape and the backdrop close it,
 * focus is trapped inside and returned to the opener, and the page behind does not scroll.
 * The intercepting route `@modal/(.)title/[id]` renders this once title pages exist.
 */
export function DetailModal({ seed, layoutId, onClose, children }: DetailModalProps) {
  const policy = useMotionPolicy()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const open = seed !== null
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )

  useEffect(() => {
    if (!open) return
    openerRef.current = document.activeElement as HTMLElement | null
    const { overflow, paddingRight } = document.body.style
    const scrollbar = window.innerWidth - document.documentElement.clientWidth
    document.body.style.overflow = 'hidden'
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`
    const focusTimer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    }, 0)
    return () => {
      window.clearTimeout(focusTimer)
      document.body.style.overflow = overflow
      document.body.style.paddingRight = paddingRight
      const opener = openerRef.current
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        return
      }
      if (e.key !== 'Tab' || !dialogRef.current) return
      const nodes = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (n) => !n.hasAttribute('inert') && n.offsetParent !== null,
      )
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (!first || !last) return
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!mounted) return null
  const fade = { duration: policy.reduced ? 0.15 : 0.28 }

  return createPortal(
    <AnimatePresence>
      {seed ? (
        <div
          key="detail"
          className="fixed inset-0 z-(--z-modal) flex items-end justify-center sm:items-center sm:p-6"
        >
          <m.div
            aria-hidden="true"
            data-testid="modal-backdrop"
            className="absolute inset-0 bg-black/70 backdrop-blur-md"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fade}
            onClick={onClose}
          />
          <m.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="bg-surface border-border relative max-h-[92dvh] w-full max-w-3xl overflow-y-auto rounded-t-[var(--radius-xl)] border shadow-(--shadow-raised) sm:rounded-[var(--radius-xl)]"
            initial={{ opacity: 0, y: policy.reduced ? 0 : 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: policy.reduced ? 0 : 24 }}
            transition={fade}
          >
            <m.div
              layoutId={policy.reduced ? undefined : layoutId}
              className="relative aspect-video overflow-hidden"
              transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            >
              <ArtImage
                seed={seed}
                aspect="backdrop"
                sizes="(min-width: 768px) 768px, 100vw"
                saver={policy.saver}
                decorative
                className="h-full w-full object-cover"
              />
              <div
                aria-hidden="true"
                className="from-surface absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t to-transparent"
              />
            </m.div>
            <button
              type="button"
              onClick={onClose}
              data-autofocus
              className="text-text absolute top-3 right-3 inline-flex size-11 items-center justify-center rounded-full bg-black/70 hover:bg-black/90"
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="size-5 fill-none stroke-current stroke-2"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
              <span className="sr-only">Close</span>
            </button>
            <div className="-mt-16 flex flex-col gap-4 px-6 pb-8 sm:px-8">
              {seed.kicker ? (
                <p className="text-gold-text relative text-xs font-semibold tracking-[0.14em] uppercase">
                  {seed.kicker}
                </p>
              ) : null}
              <h2 id={titleId} className="relative text-3xl font-extrabold sm:text-4xl">
                {seed.title}
              </h2>
              {children}
            </div>
          </m.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}
