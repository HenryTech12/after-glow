'use client'

import { m } from 'framer-motion'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import type { ArtSeed } from '@/lib/art'
import { BRAND_NAME } from '@/lib/brand'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

export interface PartyTicketProps {
  seed: ArtSeed
  code: string
  /** Human-readable start, e.g. "Tonight, 8:30 PM". */
  startsAt: string
  /** Absolute link that opens the join flow with the code filled in. */
  joinUrl: string
  onRegenerate: () => void
  /** Host controls shown on the back of the ticket. */
  back: ReactNode
}

/** WhatsApp share link with the invite text and the pre-filled join link. */
export function whatsappShareUrl(title: string, code: string, joinUrl: string): string {
  const text = `Join my ${BRAND_NAME} watch party for ${title}. Code: ${code}\n${joinUrl}`
  return `https://wa.me/?text=${encodeURIComponent(text)}`
}

/**
 * Hosting ticket (spec 5.4 / 8.9): a 3D flip card with the party code on the front and host
 * controls on the back. The hidden face is inert so keyboard and screen readers only reach the
 * visible one. Reduced motion swaps the flip for a fade.
 */
export function PartyTicket({
  seed,
  code,
  startsAt,
  joinUrl,
  onRegenerate,
  back,
}: PartyTicketProps) {
  const { reduced } = useMotionPolicy()
  const [flipped, setFlipped] = useState(false)
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
  const statusId = useId()
  const controlsRef = useRef<HTMLButtonElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)

  // Keep focus on the visible face: the button that flipped the card becomes inert.
  const flip = (next: boolean) => {
    setFlipped(next)
    requestAnimationFrame(() =>
      (next ? backRef : controlsRef).current?.focus({ preventScroll: true }),
    )
  }

  useEffect(() => {
    if (copied === 'idle') return
    const t = window.setTimeout(() => setCopied('idle'), 2500)
    return () => window.clearTimeout(t)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied('copied')
    } catch {
      setCopied('failed')
    }
  }

  const face =
    'absolute inset-0 flex flex-col overflow-hidden rounded-[var(--radius-xl)] border border-border-strong bg-surface [backface-visibility:hidden]'

  return (
    <div className="relative aspect-[5/3] w-full max-w-md" style={{ perspective: 1400 }}>
      <m.div
        className="absolute inset-0"
        style={{ transformStyle: 'preserve-3d' }}
        initial={false}
        animate={reduced ? { rotateY: 0 } : { rotateY: flipped ? 180 : 0 }}
        transition={{ type: 'spring', stiffness: 160, damping: 22 }}
      >
        {/* Front: code and sharing. */}
        <m.section
          aria-label="Party ticket"
          inert={flipped}
          aria-hidden={flipped || undefined}
          className={face}
          initial={false}
          animate={reduced ? { opacity: flipped ? 0 : 1 } : { opacity: 1 }}
        >
          <div className="absolute inset-y-0 right-0 w-2/5">
            <ArtImage
              seed={seed}
              aspect="poster"
              sizes="180px"
              decorative
              className="h-full w-full object-cover"
            />
            <div className="from-surface absolute inset-0 bg-gradient-to-r to-transparent" />
          </div>
          <div className="relative flex h-full flex-col justify-between p-5">
            <div>
              <p className="text-muted text-xs font-semibold tracking-[0.14em] uppercase">
                Hosting
              </p>
              <p className="font-display text-lg font-bold">{seed.title}</p>
              <p className="text-text-2 text-sm">{startsAt}</p>
            </div>
            <div>
              <p className="text-muted text-xs">Party code</p>
              <p
                className="font-display text-gold-text text-2xl font-extrabold tracking-[0.12em]"
                data-testid="party-code"
              >
                {code}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={copy}
                aria-describedby={statusId}
                className="bg-surface-2 text-text inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
              >
                Copy
              </button>
              <a
                href={whatsappShareUrl(seed.title, code, joinUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="bg-surface-2 text-text inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
              >
                Share to WhatsApp
              </a>
              <button
                type="button"
                onClick={onRegenerate}
                className="bg-surface-2 text-text inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
              >
                Regenerate
              </button>
              <button
                ref={controlsRef}
                type="button"
                onClick={() => flip(true)}
                className="border-border-strong text-text inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold"
              >
                Controls
              </button>
            </div>
            <p
              id={statusId}
              role="status"
              className="text-gold-text absolute top-5 right-5 text-xs font-semibold"
            >
              {copied === 'copied'
                ? 'Code copied'
                : copied === 'failed'
                  ? 'Copy failed, select the code'
                  : ''}
            </p>
          </div>
        </m.section>

        {/* Back: host controls. */}
        <m.section
          aria-label="Party controls"
          inert={!flipped}
          aria-hidden={!flipped || undefined}
          className={face}
          style={{ transform: reduced ? undefined : 'rotateY(180deg)' }}
          initial={false}
          animate={reduced ? { opacity: flipped ? 1 : 0 } : { opacity: 1 }}
        >
          <div className="flex h-full flex-col gap-3 overflow-y-auto p-5">
            <div className="flex items-center justify-between">
              <p className="font-display text-lg font-bold">Party controls</p>
              <button
                ref={backRef}
                type="button"
                onClick={() => flip(false)}
                className="border-border-strong text-text inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold"
              >
                Back to code
              </button>
            </div>
            {back}
          </div>
        </m.section>
      </m.div>
    </div>
  )
}
