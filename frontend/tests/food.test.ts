// Food ordering on the mock (P5, D-129 to D-133): the same contract as the API, and the
// helpers that read Chowdeck's answers.
import { beforeEach, describe, expect, it } from 'vitest'

import { api, ApiError } from '@/lib/api/client'
import { argsFor, cartLines, entries, foodApi, glowPick, money } from '@/lib/api/food'
import { socialApi } from '@/lib/api/social'
import { resetAccounts } from '@/mocks/data/accounts'
import { consent, resetFood } from '@/mocks/data/food'
import { resetSocial } from '@/mocks/data/social'

import { signUpAndVerify } from './utils/accounts'

const PASSWORD = 'films4ever'

async function failure(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(ApiError)
  return err as ApiError
}

async function signUp(email: string, name: string) {
  await api.logout().catch(() => undefined)
  await signUpAndVerify({ email, password: PASSWORD, display_name: name })
}

async function link() {
  const { authorize_url } = await foodApi.startLink('/watch/okada-kings')
  const state = new URL(authorize_url, 'http://x').searchParams.get('state')
  return consent({ state, decision: 'allow' }).location
}

async function cartAndQuote(extra: Record<string, unknown> = {}) {
  await foodApi.call('add_to_cart', {
    restaurant_id: 'rst_mama_put',
    item_id: 'itm_jollof',
    quantity: 2,
  })
  return foodApi.quote({ arguments: { address_id: 'adr_home' }, ...extra })
}

describe('helpers', () => {
  it('formats minor units in the currency given', () => {
    expect(money(450000, 'NGN')).toMatch(/4,500\.00/)
    expect(money(1999, 'USD')).toMatch(/19\.99/)
    expect(money(500, 'JPY')).toMatch(/500/)
  })

  it('fills arguments from the schema, and refuses when a required one is unknown', () => {
    const schema = {
      properties: { delivery_address_id: {}, note: {} },
      required: ['delivery_address_id'],
    }
    expect(argsFor(schema, { address_id: 'adr_1', other: 1 })).toEqual({
      delivery_address_id: 'adr_1',
    })
    expect(argsFor(schema, { restaurant_id: 'r' })).toBeNull()
    expect(argsFor({}, { a: 1 })).toEqual({})
  })

  it('reads named lists and cart lines from results of any shape', () => {
    const result = {
      data: { vendors: [{ vendor_id: 'v1', title: 'Spot', price: 100, currency: 'NGN' }] },
    }
    expect(entries(result)).toEqual([
      { id: 'v1', name: 'Spot', detail: null, price: 100, currency: 'NGN' },
    ])
    expect(entries({ nothing: true })).toEqual([])
    expect(cartLines({ items: [{ name: 'Suya', quantity: 2, amount: 700000 }] })).toEqual([
      { name: 'Suya', quantity: 2, amount: 700000 },
    ])
  })

  it('Glow picks a main per person and a drink, and never more than six of each', () => {
    const menu = [
      { id: 'a', name: 'Suya', detail: null, price: 350000, currency: 'NGN' },
      { id: 'b', name: 'Chilled zobo', detail: null, price: 100000, currency: 'NGN' },
      { id: 'c', name: 'Kilishi', detail: null, price: 250000, currency: 'NGN' },
    ]
    expect(glowPick(menu, 4).map((p) => [p.item.id, p.quantity])).toEqual([
      ['a', 4],
      ['b', 4],
    ])
    expect(glowPick(menu, 20)[0]!.quantity).toBe(6)
    expect(glowPick([], 2)).toEqual([])
  })
})

describe('mock Chowdeck (same rules as the API)', () => {
  beforeEach(() => {
    resetAccounts()
    resetFood()
    resetSocial()
  })

  it('links through the consent page and unlinks', async () => {
    await signUp('ada@example.com', 'Ada')
    expect((await foodApi.link()).linked).toBe(false)
    expect((await failure(foodApi.tools())).code).toBe('FOOD_NOT_LINKED')
    const { authorize_url } = await foodApi.startLink('/settings')
    const state = new URL(authorize_url, 'http://x').searchParams.get('state')
    expect(consent({ state, decision: 'deny' }).location).toBe('/settings?chowdeck=denied')
    expect(consent({ state, decision: 'allow' }).location).toBe('/settings?chowdeck=error')
    expect(await link()).toBe('/watch/okada-kings?chowdeck=linked')
    expect((await foodApi.link()).linked).toBe(true)
    await foodApi.unlink()
    expect((await foodApi.link()).linked).toBe(false)
  })

  it('refuses kids profiles', async () => {
    await signUp('ada@example.com', 'Ada')
    const kid = await api.createProfile({ name: 'Tolu', kids: true })
    await api.selectProfile(kid.id)
    expect((await failure(foodApi.startLink('/settings'))).code).toBe('FOOD_KIDS')
  })

  it('places only with a key, on a fresh quote, once', async () => {
    await signUp('ada@example.com', 'Ada')
    await link()
    const roles = Object.fromEntries((await foodApi.tools()).map((t) => [t.role, t.name]))
    expect(roles.prepare).toBe('prepare_checkout')
    expect((await failure(foodApi.call('confirm_checkout', { checkout_id: 'x' }))).code).toBe(
      'FOOD_USE_CHECKOUT',
    )
    const quote = await cartAndQuote()
    expect(quote.amount_minor).toBe(900000 + 120000 + 30000)
    const order = await foodApi.place(quote.id, 'tap-1')
    expect(order.payment).toBe('paid')
    expect((await foodApi.place(quote.id, 'tap-1')).id).toBe(order.id)
    expect((await failure(foodApi.place(quote.id, 'tap-2'))).code).toBe('FOOD_QUOTE_EXPIRED')
    expect((await foodApi.orders()).map((o) => o.id)).toEqual([order.id])
  })

  it('the data export holds the Chowdeck link and the orders (D-134)', async () => {
    await signUp('ada@example.com', 'Ada')
    await link()
    const order = await foodApi.place((await cartAndQuote()).id, 'k-export')
    const { records } = await api.exportData()
    expect(records.food_links).toHaveLength(1)
    expect(records.food_orders?.map((o) => o.id)).toEqual([order.id])
    await signUp('other@example.com', 'Other')
    expect((await api.exportData()).records.food_orders).toEqual([])
  })

  it('tells the party only when asked, and only someone in the room can pin it', async () => {
    await signUp('host@example.com', 'Host')
    await link()
    const party = await socialApi.createParty({
      title_id: 'okada-kings',
      starts_at: null,
      people: [],
    })
    const order = await foodApi.place(
      (await cartAndQuote({ party_id: party.id, tell_party: true })).id,
      'k',
    )
    expect(order.told_party).toBe(true)
    const notes = (await socialApi.messages(party.id)).items.filter((m) => m.kind === 'system')
    expect(notes.map((m) => m.text)).toContain('Host ordered food 🍔')
    await signUp('other@example.com', 'Other')
    await link()
    expect((await failure(cartAndQuote({ party_id: party.id }))).code).toBe('PARTY_NOT_FOUND')
  })
})
