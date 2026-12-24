'use client'

import type { ComponentProps } from 'react'

import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useState } from 'react'

import { MotionRoot } from '@/components/motion/MotionRoot'
import { DetailModal } from '@/components/3d/DetailModal'
import type { TitleDetail } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { useUi } from '@/lib/store/ui'

import { TitleDetailBody } from './TitleDetailBody'

/** The title detail as a modal over the current page (intercepted route). */
function TitleModalInner({ title }: { title: TitleDetail }) {
  const router = useRouter()
  const openedFrom = useUi((s) => s.openedFrom)
  const setOpenedFrom = useUi((s) => s.setOpenedFrom)
  const [open, setOpen] = useState(true)
  const layoutId = openedFrom?.slug === title.slug ? openedFrom.layoutId : undefined

  const close = useCallback(() => {
    setOpen(false)
    setOpenedFrom(null)
    router.back()
  }, [router, setOpenedFrom])

  return (
    <DetailModal seed={open ? artSeed(title) : null} layoutId={layoutId} onClose={close}>
      <TitleDetailBody title={title} level={3} />
    </DetailModal>
  )
}

/**
 * TitleModal inside its motion island (D-035): its posters and transitions animate.
 *
 * A soft navigation elsewhere keeps the slot's last state, so the modal shows only while the
 * URL is still this title's (D-038: this replaces a catch-all slot page, which made every page
 * outside the app shell unreachable under Next's strict route matching).
 */
export function TitleModal(props: ComponentProps<typeof TitleModalInner>) {
  const pathname = decodeURIComponent(usePathname())
  const { slug, id } = props.title
  if (pathname !== `/title/${slug}` && pathname !== `/title/${id}`) return null
  return (
    <MotionRoot>
      <TitleModalInner {...props} />
    </MotionRoot>
  )
}
