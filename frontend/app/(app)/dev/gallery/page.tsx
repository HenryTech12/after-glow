import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'

import { isDevGalleryEnabled } from '@/lib/dev'

import { Gallery } from './Gallery'

export const metadata: Metadata = {
  title: 'Component gallery',
  robots: { index: false, follow: false },
}

/** Development-only gallery of the design system and 3D kit (spec 15, Increment 2). */
export default async function GalleryPage() {
  await connection()
  if (!isDevGalleryEnabled(process.env)) notFound()
  return <Gallery />
}
