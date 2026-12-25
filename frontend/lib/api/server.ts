// Server-side API access for pages (server components only). Pages import `api` from here, not
// from ./client, so that with the catalogue live every server render speaks for its viewer:
// - their session cookie (signed-in profiles and their age limits);
// - with RENDER_KEY (the API's shared key, server-only), the viewer's IP (for rate limits) and
//   country (for territory rules): otherwise the API would see the web server's own address
//   and region. The country comes from the hosting edge's header, VIEWER_COUNTRY_HEADER.
// Reading the request headers makes those pages render per request, which they must: answers
// differ by territory and profile. Mock builds never read them, so pages stay static there.
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'

import { ApiError, CATALOGUE_LIVE, api, setViewerHeaders } from './client'
import type { TitleDetail } from './types'

export { api }

const RENDER_KEY = process.env.RENDER_KEY ?? ''
const COUNTRY_HEADER = (process.env.VIEWER_COUNTRY_HEADER ?? 'x-vercel-ip-country').toLowerCase()

function viewerIp(h: Headers): string | null {
  const forwarded = h.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || h.get('x-real-ip')?.trim() || null
}

if (CATALOGUE_LIVE) {
  setViewerHeaders(async () => {
    const h = await headers()
    const out: Record<string, string> = {}
    const cookie = h.get('cookie')
    if (cookie) out.cookie = cookie
    if (RENDER_KEY) {
      out['x-afterglow-render-key'] = RENDER_KEY
      const ip = viewerIp(h)
      if (ip) out['x-afterglow-viewer-ip'] = ip
      const country = h.get(COUNTRY_HEADER)
      if (country) out['x-afterglow-viewer-country'] = country
    }
    return out
  })
}

/** Why a title exists but this viewer may not watch it (server-checked, D-067). */
export type Blocked = {
  code: 'TITLE_NOT_AVAILABLE_IN_REGION' | 'TITLE_AGE_RESTRICTED'
  message: string
}

const BLOCKED = new Set(['TITLE_NOT_AVAILABLE_IN_REGION', 'TITLE_AGE_RESTRICTED'])

/** Server-side title lookup: a missing title becomes the 404 page; a title this viewer may not
 * watch (territory or age) comes back as `blocked`; other errors propagate. */
export async function getTitleView(
  id: string,
): Promise<{ title: TitleDetail; blocked: null } | { title: null; blocked: Blocked }> {
  try {
    return { title: await api.title(id), blocked: null }
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound()
    if (err instanceof ApiError && err.status === 403 && BLOCKED.has(err.code)) {
      return { title: null, blocked: { code: err.code as Blocked['code'], message: err.message } }
    }
    throw err
  }
}
