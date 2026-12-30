// Food ordering with Chowdeck (P5, D-129 to D-133). The API talks to Chowdeck's MCP server on
// this account's behalf; this file only knows our own routes. Every rule is on the server:
// an order is placed only by `place`, and only the "Place order" button calls it.
import { apiGet, apiRequest } from './client'
import type { FoodLinkStatus, FoodOrder, FoodQuote, FoodTool, FoodToolSchema } from './types'

const enc = encodeURIComponent

export const foodApi = {
  link: () => apiGet<FoodLinkStatus>('/food/link'),
  startLink: (next: string) =>
    apiRequest<{ authorize_url: string }>('/food/link', { method: 'POST', body: { next } }),
  unlink: () => apiRequest<void>('/food/link', { method: 'DELETE' }),
  tools: () => apiGet<{ tools: FoodTool[] }>('/food/tools').then((r) => r.tools),
  call: (name: string, args: Record<string, unknown>) =>
    apiRequest<{ result: unknown }>(`/food/tools/${enc(name)}`, {
      method: 'POST',
      body: { arguments: args },
    }).then((r) => r.result),
  quote: (body: {
    arguments: Record<string, unknown>
    title_id?: string | null
    party_id?: string | null
    tell_party?: boolean
  }) => apiRequest<FoodQuote>('/food/quotes', { method: 'POST', body }),
  /** The "Place order" tap. The key makes a repeated tap (or a retry) the same order. */
  place: (quoteId: string, idempotencyKey: string) =>
    apiRequest<FoodOrder>(`/food/quotes/${enc(quoteId)}/place`, {
      method: 'POST',
      idempotencyKey,
    }),
  orders: () => apiGet<{ items: FoodOrder[] }>('/food/orders').then((r) => r.items),
  order: (id: string) => apiGet<FoodOrder>(`/food/orders/${enc(id)}`),
}

/** An amount in minor units, in the currency Chowdeck gave (NGN 450000 → ₦4,500.00). */
export function money(minor: number, currency: string): string {
  const f = new Intl.NumberFormat(undefined, { style: 'currency', currency })
  const digits = f.resolvedOptions().maximumFractionDigits ?? 2
  return f.format(minor / 10 ** digits)
}

/**
 * Arguments for a tool from values we already know, matched to the properties its own input
 * schema declares (exactly, or one known `…_id` the property name ends with). Null when a
 * required property can't be filled.
 */
export function argsFor(
  schema: FoodToolSchema,
  known: Record<string, unknown>,
): Record<string, unknown> | null {
  const props = Object.keys(schema.properties ?? {})
  const out: Record<string, unknown> = {}
  for (const p of props) {
    if (known[p] !== undefined && known[p] !== '') {
      out[p] = known[p]
      continue
    }
    const near = Object.keys(known).filter(
      (k) => k.endsWith('_id') && (p.endsWith(k) || k.endsWith(p)) && known[k] !== undefined,
    )
    if (near.length === 1) out[p] = known[near[0]!]
  }
  return (schema.required ?? []).every((r) => out[r] !== undefined) ? out : null
}

export interface FoodEntry {
  id: string
  name: string
  detail: string | null
  /** Minor units, when the entry has a price. */
  price: number | null
  currency: string | null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** The first list of named things in a tool's result (addresses, restaurants, menu items). */
export function entries(result: unknown): FoodEntry[] {
  const lists: unknown[][] = []
  const visit = (v: unknown, depth: number) => {
    if (depth > 3) return
    if (Array.isArray(v)) lists.push(v)
    else if (isRecord(v)) for (const x of Object.values(v)) visit(x, depth + 1)
  }
  visit(result, 0)
  const currency = isRecord(result) && typeof result.currency === 'string' ? result.currency : null
  for (const list of lists) {
    const out: FoodEntry[] = []
    for (const item of list.slice(0, 60)) {
      if (!isRecord(item)) continue
      const id = item.id ?? item[Object.keys(item).find((k) => k.endsWith('_id')) ?? '']
      const name = item.name ?? item.label ?? item.title
      if ((typeof id !== 'string' && typeof id !== 'number') || typeof name !== 'string') continue
      const price = [item.price, item.amount].find((p) => Number.isInteger(p)) as number | undefined
      const detail = [item.line, item.description, item.address]
        .concat(typeof item.eta_min === 'number' ? [`About ${item.eta_min} min`] : [])
        .find((d) => typeof d === 'string') as string | undefined
      out.push({
        id: String(id),
        name: name.slice(0, 120),
        detail: detail?.slice(0, 160) ?? null,
        price: price ?? null,
        currency: typeof item.currency === 'string' ? item.currency : currency,
      })
    }
    if (out.length) return out
  }
  return []
}

/** The cart's lines from a cart tool's result: name, quantity and amount. */
export function cartLines(result: unknown): { name: string; quantity: number; amount: number }[] {
  if (!isRecord(result)) return []
  const raw = Array.isArray(result.lines)
    ? result.lines
    : Array.isArray(result.items)
      ? result.items
      : []
  return raw
    .filter(isRecord)
    .map((l) => ({
      name: typeof l.name === 'string' ? l.name : '',
      quantity: Number.isInteger(l.quantity) ? (l.quantity as number) : 1,
      amount: Number.isInteger(l.amount) ? (l.amount as number) : 0,
    }))
    .filter((l) => l.name)
}

/**
 * Glow's pick (D-132): one main per person and something to drink, from the menu on screen.
 * It only fills the cart; the order is placed by the person's own tap on "Place order".
 */
export function glowPick(
  menu: FoodEntry[],
  people: number,
): { item: FoodEntry; quantity: number }[] {
  const priced = menu.filter((m) => m.price !== null)
  if (!priced.length) return []
  const drink = priced.find((m) => /zobo|drink|juice|water|chapman|soda|tea|smoothie/i.test(m.name))
  const mains = priced.filter((m) => m !== drink).sort((a, b) => (b.price ?? 0) - (a.price ?? 0))
  const pick: { item: FoodEntry; quantity: number }[] = []
  if (mains[0]) pick.push({ item: mains[0], quantity: Math.max(1, Math.min(people, 6)) })
  if (drink) pick.push({ item: drink, quantity: Math.max(1, Math.min(people, 6)) })
  return pick
}
