// Query keys in their own module, so a view can name its cache entries without loading
// TanStack Query (D-057).
import type { TitleQuery } from './types'

/** Query keys in one place, so invalidation stays explicit. */
export const qk = {
  home: ['home'] as const,
  facets: ['facets'] as const,
  titles: (q: TitleQuery & { ids?: readonly string[] }) => ['titles', q] as const,
  title: (id: string) => ['title', id] as const,
  similar: (id: string) => ['title', id, 'similar'] as const,
  reviews: (id: string) => ['title', id, 'reviews'] as const,
  search: (q: string) => ['search', q] as const,
  popularSearches: ['search', 'popular'] as const,
  person: (slug: string) => ['person', slug] as const,
}
