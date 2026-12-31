// Food ordering for the preview (P5, D-129 to D-133), with the API's rules over a made-up
// Chowdeck: linking goes through a stand-in consent page (/preview/chowdeck), tools come from a
// list with roles, a quote is single use, only "Place order" places, "paid" comes from the
// checkout status, orders move on by themselves (about every 20 s) and a party can be told. The
// restaurants, menus, addresses and every tool name other than the five Chowdeck named are
// placeholders, as in the API's stand-in.
import type { FoodLinkStatus, FoodOrder, FoodQuote, FoodTool } from '@/lib/api/types'

import { registerAccountData, viewer } from './accounts'
import { MockError } from './errors'
import { noteOrder, requirePartyRoom } from './social'

const STORAGE_KEY = 'afterglow-mock-food'
const STEPS = ['confirmed', 'preparing', 'picked_up', 'arriving', 'delivered']
const STEP_MS = 20_000
const QUOTE_MS = 15 * 60 * 1000
const DELIVERY_FEE = 120000
const SERVICE_FEE = 30000

const RESTAURANTS = [
  { id: 'rst_mama_put', name: 'Mama Put Kitchen', eta_min: 35 },
  { id: 'rst_suya_spot', name: 'Night Suya Spot', eta_min: 25 },
]
const MENUS: Record<string, { id: string; name: string; price: number }[]> = {
  rst_mama_put: [
    { id: 'itm_jollof', name: 'Party jollof with chicken', price: 450000 },
    { id: 'itm_ofada', name: 'Ofada rice and ayamase', price: 520000 },
    { id: 'itm_dodo', name: 'Extra dodo', price: 80000 },
  ],
  rst_suya_spot: [
    { id: 'itm_suya', name: 'Beef suya (large)', price: 350000 },
    { id: 'itm_kilishi', name: 'Kilishi pack', price: 250000 },
    { id: 'itm_zobo', name: 'Chilled zobo', price: 100000 },
  ],
}
const ADDRESSES = [
  { id: 'adr_home', label: 'Home', line: '12 Admiralty Way, Lekki' },
  { id: 'adr_work', label: 'Work', line: '3 Broad Street, Lagos Island' },
]

const schema = (props: Record<string, 's' | 'i'>, required: string[]) => ({
  type: 'object',
  properties: Object.fromEntries(
    Object.entries(props).map(([k, v]) => [k, { type: v === 's' ? 'string' : 'integer' }]),
  ),
  required,
})

const TOOLS: FoodTool[] = [
  ['list_addresses', 'addresses', 'List the customer’s saved delivery addresses.', schema({}, [])],
  [
    'search_restaurants',
    'restaurants',
    'Find restaurants that deliver to a saved address.',
    schema({ address_id: 's', query: 's' }, ['address_id']),
  ],
  [
    'get_menu',
    'menu',
    'Get the menu items of a restaurant.',
    schema({ restaurant_id: 's' }, ['restaurant_id']),
  ],
  [
    'add_to_cart',
    'cart_add',
    'Add a menu item to the cart, or change its quantity.',
    schema({ restaurant_id: 's', item_id: 's', quantity: 'i' }, [
      'restaurant_id',
      'item_id',
      'quantity',
    ]),
  ],
  ['view_cart', 'cart_view', 'Show the customer’s cart.', schema({}, [])],
  [
    'prepare_checkout',
    'prepare',
    'Price the cart for delivery. Places nothing.',
    schema({ address_id: 's' }, ['address_id']),
  ],
  [
    'confirm_checkout',
    'confirm',
    'Place the order for a prepared checkout.',
    schema({ checkout_id: 's' }, ['checkout_id']),
  ],
  [
    'get_checkout_status',
    'checkout_status',
    'Payment status of a checkout.',
    schema({ checkout_id: 's' }, ['checkout_id']),
  ],
  [
    'get_order_status',
    'order_status',
    'Current status of an order.',
    schema({ order_id: 's' }, ['order_id']),
  ],
  [
    'get_order_timeline',
    'order_timeline',
    'Every step of an order so far.',
    schema({ order_id: 's' }, ['order_id']),
  ],
].map(([name, role, description, input_schema]) => ({
  name,
  role,
  description,
  input_schema,
})) as FoodTool[]

interface StoredOrder extends FoodOrder {
  user: string
  placed_at: number
  tell_party: boolean
  profile_name: string
}
interface Stored {
  links: Record<string, string>
  states: Record<string, { user: string; next: string }>
  carts: Record<string, { restaurant: string | null; items: Record<string, number> }>
  quotes: Record<
    string,
    FoodQuote & {
      user: string
      title_id: string | null
      party_id: string | null
      tell_party: boolean
      used: boolean
    }
  >
  orders: StoredOrder[]
  placed: Record<string, string>
}

let memory: Stored | null = null
const empty = (): Stored => ({
  links: {},
  states: {},
  carts: {},
  quotes: {},
  orders: [],
  placed: {},
})

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
function load(): Stored {
  const s = storage()
  if (!s) return (memory ??= empty())
  try {
    const raw = s.getItem(STORAGE_KEY)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Partial<Stored>) } : empty()
  } catch {
    return empty()
  }
}
function save(db: Stored) {
  const s = storage()
  if (!s) memory = db
  else s.setItem(STORAGE_KEY, JSON.stringify(db))
}
function change<T>(fn: (db: Stored) => T): T {
  const db = load()
  const out = fn(db)
  save(db)
  return out
}
const iso = (t: number) => new Date(t).toISOString()
const token = () => Math.random().toString(36).slice(2, 12)

/** Test helper: forget every link, cart and order. */
export function resetFood() {
  memory = null
  storage()?.removeItem(STORAGE_KEY)
}

function who(): { user: string; name: string } {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  if (!v.profile) throw new MockError(403, 'PROFILE_REQUIRED', 'Choose a profile first.')
  if (v.profile.kids) {
    throw new MockError(403, 'FOOD_KIDS', 'Food ordering isn’t available on kids profiles.')
  }
  return { user: v.user.id, name: v.profile.name }
}
function linkedUser(db: Stored): { user: string; name: string } {
  const me = who()
  if (!db.links[me.user])
    throw new MockError(409, 'FOOD_NOT_LINKED', 'Link your Chowdeck account first.')
  return me
}

export function linkStatus(): FoodLinkStatus {
  const v = viewer()
  if (!v) throw new MockError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  const at = load().links[v.user.id]
  return {
    enabled: true,
    linked: Boolean(at),
    linked_at: at ?? null,
    scopes: at
      ? [
          'identity:read',
          'addresses:read',
          'catalog:read',
          'cart:write',
          'checkout:write',
          'orders:read',
        ]
      : [],
  }
}

export function startLink(body: Record<string, unknown>): { authorize_url: string } {
  const me = who()
  const next =
    typeof body.next === 'string' && body.next.startsWith('/') && !body.next.startsWith('//')
      ? body.next
      : '/settings'
  const state = token()
  change((db) => {
    db.states[state] = { user: me.user, next }
  })
  return { authorize_url: `/preview/chowdeck?state=${state}` }
}

/** Adds ?chowdeck=<outcome> to the path, before any #fragment (as the API does). */
function withOutcome(next: string, outcome: string): string {
  const [path = '', fragment] = next.split('#', 2)
  const sep = path.includes('?') ? '&' : '?'
  return `${path}${sep}chowdeck=${outcome}${fragment === undefined ? '' : `#${fragment}`}`
}

/** The stand-in consent page's answer: where the browser goes next. */
export function consent(body: Record<string, unknown>): { location: string } {
  return change((db) => {
    const state = typeof body.state === 'string' ? body.state : ''
    const saved = db.states[state]
    delete db.states[state]
    if (!saved) return { location: '/settings?chowdeck=error' }
    if (body.decision !== 'allow') return { location: withOutcome(saved.next, 'denied') }
    db.links[saved.user] = iso(Date.now())
    return { location: withOutcome(saved.next, 'linked') }
  })
}

export function unlink(): void {
  const me = who()
  change((db) => {
    delete db.links[me.user]
    delete db.carts[me.user]
  })
}

export function tools(): { tools: FoodTool[] } {
  linkedUser(load())
  return { tools: TOOLS }
}

function cartOut(db: Stored, user: string) {
  const cart = db.carts[user] ?? { restaurant: null, items: {} }
  const menu = MENUS[cart.restaurant ?? ''] ?? []
  const lines = Object.entries(cart.items)
    .map(([id, q]) => {
      const item = menu.find((m) => m.id === id)
      return item ? { item_id: id, name: item.name, quantity: q, amount: item.price * q } : null
    })
    .filter((l) => l !== null)
  return { lines, subtotal: lines.reduce((a, l) => a + l.amount, 0), currency: 'NGN' }
}

export function callTool(name: string, body: Record<string, unknown>): { result: unknown } {
  return change((db) => {
    const me = linkedUser(db)
    const tool = TOOLS.find((t) => t.name === name)
    if (!tool)
      throw new MockError(502, 'FOOD_TOOL_MISSING', 'Chowdeck doesn’t offer that step right now.')
    if (['prepare', 'confirm', 'guarded'].includes(tool.role)) {
      throw new MockError(
        403,
        'FOOD_USE_CHECKOUT',
        'Prices and orders go through the checkout steps.',
      )
    }
    const args = (body.arguments ?? {}) as Record<string, unknown>
    for (const r of tool.input_schema.required ?? []) {
      if (args[r] === undefined || args[r] === '')
        throw new MockError(422, 'VALIDATION_ERROR', `Missing ${r}.`)
    }
    const failed = (m: string) => new MockError(422, 'FOOD_TOOL_FAILED', m)
    switch (tool.role) {
      case 'addresses':
        return { result: { addresses: ADDRESSES } }
      case 'restaurants': {
        if (!ADDRESSES.some((a) => a.id === args.address_id))
          throw failed('Choose one of your saved addresses.')
        const q = String(args.query ?? '').toLowerCase()
        return {
          result: { restaurants: RESTAURANTS.filter((r) => r.name.toLowerCase().includes(q)) },
        }
      }
      case 'menu': {
        const items = MENUS[String(args.restaurant_id)]
        if (!items) throw failed('That restaurant isn’t available.')
        return { result: { items: items.map((i) => ({ ...i, currency: 'NGN' })) } }
      }
      case 'cart_add': {
        const rid = String(args.restaurant_id)
        const iid = String(args.item_id)
        const qty = Number(args.quantity)
        if (!MENUS[rid]?.some((i) => i.id === iid) || !Number.isInteger(qty)) {
          throw failed('That item isn’t on this menu.')
        }
        let cart = db.carts[me.user]
        if (!cart || cart.restaurant !== rid)
          cart = db.carts[me.user] = { restaurant: rid, items: {} }
        if (qty <= 0) delete cart.items[iid]
        else cart.items[iid] = Math.min(qty, 20)
        return { result: cartOut(db, me.user) }
      }
      default:
        return { result: cartOut(db, me.user) }
    }
  })
}

export function quote(body: Record<string, unknown>): FoodQuote {
  return change((db) => {
    const me = linkedUser(db)
    const partyId = typeof body.party_id === 'string' && body.party_id ? body.party_id : null
    if (partyId) requirePartyRoom(partyId)
    const args = (body.arguments ?? {}) as Record<string, unknown>
    if (!ADDRESSES.some((a) => a.id === args.address_id)) {
      throw new MockError(422, 'VALIDATION_ERROR', 'Missing address_id.')
    }
    const cart = cartOut(db, me.user)
    if (!cart.lines.length) throw new MockError(422, 'FOOD_TOOL_FAILED', 'Your cart is empty.')
    const id = `fq_${token()}`
    const q: FoodQuote = {
      id,
      amount_minor: cart.subtotal + DELIVERY_FEE + SERVICE_FEE,
      currency: 'NGN',
      lines: cart.lines.map((l) => ({
        name: l.name,
        quantity: l.quantity,
        amount_minor: l.amount,
      })),
      fees: [
        { label: 'Subtotal', amount_minor: cart.subtotal },
        { label: 'Delivery fee', amount_minor: DELIVERY_FEE },
        { label: 'Service fee', amount_minor: SERVICE_FEE },
      ],
      eta_min: 35,
      expires_at: iso(Date.now() + QUOTE_MS),
    }
    db.quotes[id] = {
      ...q,
      user: me.user,
      title_id: typeof body.title_id === 'string' ? body.title_id : null,
      party_id: partyId,
      tell_party: Boolean(body.tell_party && partyId),
      used: false,
    }
    return q
  })
}

function advance(o: StoredOrder): void {
  const steps = Math.min(STEPS.length, 1 + Math.floor((Date.now() - o.placed_at) / STEP_MS))
  o.timeline = STEPS.slice(0, steps).map((status, i) => ({
    status,
    at: iso(o.placed_at + i * STEP_MS),
  }))
  o.status = STEPS[steps - 1] ?? null
  o.delivered = o.status === 'delivered'
}
const out = (o: StoredOrder): FoodOrder => ({
  id: o.id,
  amount_minor: o.amount_minor,
  currency: o.currency,
  payment: o.payment,
  status: o.status,
  delivered: o.delivered,
  title_id: o.title_id,
  party_id: o.party_id,
  told_party: o.told_party,
  payment_url: o.payment_url,
  timeline: o.timeline,
  created_at: o.created_at,
})

export function place(quoteId: string, key: string | null): FoodOrder {
  if (!key) throw new MockError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header.')
  const { order, tell } = change((db) => {
    const me = linkedUser(db)
    const earlier = db.placed[`${me.user}:${key}`]
    const found = earlier ? db.orders.find((o) => o.id === earlier) : undefined
    if (found) return { order: out(found), tell: null }
    const q = db.quotes[quoteId]
    if (!q || q.used || q.user !== me.user || Date.parse(q.expires_at) < Date.now()) {
      throw new MockError(
        410,
        'FOOD_QUOTE_EXPIRED',
        'That price has expired. Check the order again.',
      )
    }
    q.used = true
    const o: StoredOrder = {
      id: crypto.randomUUID(),
      amount_minor: q.amount_minor,
      currency: q.currency,
      payment: 'paid',
      status: null,
      delivered: false,
      title_id: q.title_id,
      party_id: q.party_id,
      told_party: q.tell_party,
      payment_url: null,
      timeline: [],
      created_at: iso(Date.now()),
      user: me.user,
      placed_at: Date.now(),
      tell_party: q.tell_party,
      profile_name: me.name,
    }
    advance(o)
    db.orders.push(o)
    db.placed[`${me.user}:${key}`] = o.id
    db.carts[me.user] = { restaurant: null, items: {} }
    return {
      order: out(o),
      tell: q.tell_party && q.party_id ? { party: q.party_id, name: me.name } : null,
    }
  })
  if (tell) noteOrder(tell.party, tell.name)
  return order
}

export function orders(): { items: FoodOrder[] } {
  return change((db) => {
    const me = who()
    const since = Date.now() - 12 * 60 * 60 * 1000
    const mine = db.orders.filter((o) => o.user === me.user && o.placed_at > since)
    mine.forEach(advance)
    return {
      items: mine
        .sort((a, b) => b.placed_at - a.placed_at)
        .slice(0, 5)
        .map(out),
    }
  })
}

export function order(id: string): FoodOrder {
  return change((db) => {
    const me = who()
    const o = db.orders.find((x) => x.id === id && x.user === me.user)
    if (!o) throw new MockError(404, 'FOOD_ORDER_NOT_FOUND', 'We can’t find that order.')
    advance(o)
    return out(o)
  })
}

// "Export my data" (D-134): the Chowdeck link (the mock keeps no tokens) and the orders.
registerAccountData({
  exportFor: (userId) => {
    const db = load()
    return {
      records: {
        food_links: db.links[userId] ? [{ user_id: userId, linked_at: db.links[userId] }] : [],
        food_orders: db.orders.filter((o) => o.user === userId),
      },
    }
  },
  remove: (userId) =>
    change((db) => {
      delete db.links[userId]
      db.orders = db.orders.filter((o) => o.user !== userId)
    }),
})
