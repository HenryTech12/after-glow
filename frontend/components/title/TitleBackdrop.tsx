'use client'

import { ArtImage } from '@/components/art/ArtImage'
import type { ArtSeed } from '@/lib/art'
import { useMotionPolicy } from '@/lib/hooks/useMotionPolicy'

/** The full title page's backdrop: the one part of its top that reads a device setting. */
export function TitleBackdrop({ seed }: { seed: ArtSeed }) {
  const policy = useMotionPolicy()
  return (
    <ArtImage
      seed={seed}
      aspect="backdrop"
      sizes="100vw"
      saver={policy.saver}
      priority
      decorative
      className="h-full w-full object-cover"
    />
  )
}
