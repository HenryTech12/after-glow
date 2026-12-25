// Server-side API access for pages (server components only). Pages import `api` from here, not
// from ./client, so that with the catalogue live every server render speaks for its viewer:
// - their session cookie (signed-in profiles and their age limits);
// - with RENDER_KEY (the API's shared key, server-only), the viewer's IP (for rate limits) and
//   country (for territory rules): otherwise the API would see the web server's own address
//   and region. The country comes from the hosting edge's header, VIEWER_COUNTRY_HEADER.
// Reading the request headers makes those pages render per request, which they must: answers
// differ by territory and profile. Mock builds never read them, so pages stay static there.
// RENDER_KEY never reaches a browser: `server-only` fails the build if a client component
// imports this module, and the key is read from a plain (not NEXT_PUBLIC_) variable, which
// Next.js never inlines into client bundles. CI also greps the built client files for it.
import 'server-only'

import { unstable_cache } from 'next/cache'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { cache } from 'react'

import {
  ApiError,
  CATALOGUE_LIVE,
  LIVE_BASE,
  TIMEOUT_MS,
  apiGet,
  buildPath,
  api as clientApi,
  readError,
  setViewerHeaders,
} from './client'
import type { TitleDetail, TitleQuery } from './types'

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

// ---- Render cache (D-069) ---------------------------------------------------------------------
// With the catalogue live, every page view would ask the API for the same answers again. A
// catalogue answer depends only on the viewer's territory and age ceiling (D-067), so server
// renders share it per scope: one small request (`/catalogue/scope`) tells the page whom it
// renders for, and the catalogue version (generation, bumped by every Studio, licence and status
// change, plus the next licence boundary). The answers are cached under that scope and version,
// so a change in Studio or a licence starting or ending moves every page to new entries at once.
// The cached request names the scope itself (RENDER_KEY with the viewer's country and ceiling)
// and carries no cookie, so nothing personal is cached. Search is not cached: it is per query
// and rate-limited per viewer. Without RENDER_KEY there is no cache (the API could not tell the
// scope from a request that names it).

/** What the API says a server render depends on (GET /catalogue/scope). */
interface RenderScope {
  territory: string
  age_ceiling: number | null
  signed_in: boolean
  /** Null when the API's cache store is down: then nothing is cached. */
  version: string | null
}

/** Seconds an entry may live even if no change moves the version on (a safety net). */
const RENDER_CACHE_SECONDS = 60
const RENDER_CACHE = CATALOGUE_LIVE && Boolean(RENDER_KEY)

/** Once per request: whom this render is for. Null if the API cannot say. */
const renderScope = cache(async (): Promise<RenderScope | null> => {
  try {
    const scope = await apiGet<RenderScope>('/catalogue/scope')
    return scope.version ? scope : null
  } catch {
    return null
  }
})

type Params = Record<string, string | number | boolean | readonly string[] | undefined>

/** A catalogue read for exactly this scope, without the viewer's cookie or IP. */
async function scopedGet<T>(path: string, params: Params | undefined, scope: RenderScope) {
  const response = await fetch(`${LIVE_BASE}${buildPath(path, params)}`, {
    headers: {
      Accept: 'application/json',
      'x-afterglow-render-key': RENDER_KEY,
      'x-afterglow-viewer-country': scope.territory,
      'x-afterglow-viewer-max-age': scope.age_ceiling === null ? 'none' : String(scope.age_ceiling),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  // Errors throw, and thrown errors are never cached: a 403 or 404 is asked again next time.
  if (!response.ok) throw await readError(response)
  return (await response.json()) as T
}

/** `path` for this render's scope: from the cache, or from the API and then cached. Asked once
 * per request (the page and its metadata both want the title). */
const cachedRead = cache(async (name: string, path: string, paramsJson: string) => {
  const params = JSON.parse(paramsJson) as Params | undefined
  const scope = await renderScope()
  if (!scope) return apiGet<unknown>(path, params)
  const key = [
    'catalogue-render',
    name,
    buildPath(path, params),
    `v:${scope.version}`,
    `t:${scope.territory}`,
    `a:${scope.age_ceiling ?? 'none'}`,
    scope.signed_in ? 'signed-in' : 'guest',
  ]
  return unstable_cache(() => scopedGet<unknown>(path, params, scope), key, {
    revalidate: RENDER_CACHE_SECONDS,
    tags: [`catalogue-version:${scope.version}`],
  })()
})

function cachedGet<T>(name: string, path: string, params?: Params): Promise<T> {
  return cachedRead(name, path, JSON.stringify(params ?? null)) as Promise<T>
}

/** The API for server components. With the render cache on, catalogue reads go through it;
 * everything else (and every read without RENDER_KEY) is the plain client. */
export const api: typeof clientApi = RENDER_CACHE
  ? {
      ...clientApi,
      home: () => cachedGet('home', '/home'),
      facets: () => cachedGet('facets', '/catalogue/facets'),
      titles: (query: TitleQuery & { ids?: readonly string[] }) =>
        cachedGet('titles', '/titles', { ...query }),
      title: (id: string) => cachedGet('title', `/titles/${encodeURIComponent(id)}`),
      similar: (id: string) => cachedGet('similar', `/titles/${encodeURIComponent(id)}/similar`),
      personTitles: (slug: string) =>
        cachedGet('person', `/people/${encodeURIComponent(slug)}/titles`),
    }
  : clientApi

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
