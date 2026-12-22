'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useState } from 'react'

import { DetailModal } from '@/components/3d/DetailModal'
import type { TitleDetail } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'
import { useUi } from '@/lib/store/ui'

import { TitleDetailBody } from './TitleDetailBody'

/** The title detail as a modal over the current page (intercepted route). */
export function TitleModal({ title }: { title: TitleDetail }) {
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
      <TitleDetailBody title={title} />
    </DetailModal>
  )
}
