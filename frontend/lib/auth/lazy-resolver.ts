import type { FieldValues, Resolver } from 'react-hook-form'

import { afterLoad } from '@/lib/afterLoad'

// Form validation (Zod and its React Hook Form resolver) is needed only when a form is checked,
// on submit and then as fields change, so it is not in the sign-in routes' first load. It is
// fetched once the page is idle after `load`, so the first submit does not wait for it (D-052).

type Resolvers = typeof import('./resolvers')

let loading: Promise<Resolvers> | null = null

export function loadResolvers(): Promise<Resolvers> {
  loading ??= import('./resolvers').catch((err: unknown) => {
    loading = null
    throw err
  })
  return loading
}

let prefetching = false

function prefetch() {
  if (prefetching || typeof window === 'undefined') return
  prefetching = true
  void afterLoad().then(() => {
    const run = () => void loadResolvers().catch(() => undefined)
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1))
    idle(run, { timeout: 3000 })
  })
}

/** A resolver that loads the real one (from lib/auth/resolvers) on first use. */
export function lazyResolver<T extends FieldValues>(
  pick: (mod: Resolvers) => Resolver<T>,
): Resolver<T> {
  prefetch()
  return async (values, context, options) => pick(await loadResolvers())(values, context, options)
}
