import { notFound } from 'next/navigation'

import { ApiError, api } from './client'
import type { TitleDetail } from './types'

/** Server-side title lookup: a missing title becomes the 404 page, other errors propagate. */
export async function getTitleOr404(id: string): Promise<TitleDetail> {
  try {
    return await api.title(id)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound()
    throw err
  }
}
