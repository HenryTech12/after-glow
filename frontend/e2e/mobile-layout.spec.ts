import { expect, type Page, test } from '@playwright/test'

import { signUp } from './helpers'
import { layoutIssues } from './layout-checks'

// Phone layout (owner bug report, 2026-12-24): on Android the title view opened from /discover
// was cut off on the right, had no side padding and showed an empty art box. The browse pages
// were wider than the screen (the filter labels escaped their scrolling row, D-058), so Chrome
// laid the whole page out at ~1215 px. These checks run on Pixel 7 and on a 360 px Android
// viewport: no horizontal overflow, side padding, and visible artwork on the title view from
// every entry point, plus the overflow check on every route.

const PHONES = [
  { name: 'Pixel 7', viewport: undefined },
  { name: '360 px Android', viewport: { width: 360, height: 740 } },
]

/** The page fits the phone: no layout viewport wider than the screen, nothing to swipe to. */
async function expectNoOverflow(page: Page, where: string) {
  const width = page.viewportSize()!.width
  const m = await page.evaluate(() => ({
    inner: window.innerWidth,
    scroll: document.documentElement.scrollWidth,
  }))
  expect.soft(m.inner, `${where}: layout viewport width`).toBe(width)
  expect.soft(m.scroll, `${where}: page scroll width`).toBeLessThanOrEqual(width)
}

/** The modal or the full title page: padded, inside the screen, artwork shown. */
async function expectTitleView(page: Page, scope: 'modal' | 'page', where: string) {
  // The art flies in from the card (D-054); measure once it has landed.
  await page.waitForTimeout(1200)
  await expectNoOverflow(page, where)
  const width = page.viewportSize()!.width
  const m = await page.evaluate((scope) => {
    const root =
      scope === 'modal'
        ? document.querySelector<HTMLElement>('[role="dialog"]')!
        : document.querySelector<HTMLElement>('main article')!
    const heading = root.querySelector(scope === 'modal' ? 'h2' : 'h1')!.getBoundingClientRect()

    // Everything in the view, except what sits in its own scroller (episode and "More like
    // this" rows) or is visually hidden, must lie within the screen.
    const scrolled = (el: Element) => {
      for (let a = el.parentElement; a && a !== root; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') return true
      }
      return false
    }
    const outside = [...root.querySelectorAll('*')]
      .filter((el) => !scrolled(el) && !el.closest('.sr-only'))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.left < -0.5 || r.right > innerWidth + 0.5))
      .slice(0, 3)
      .map(
        ({ el, r }) =>
          `${el.tagName} "${(el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(r.left)}–${Math.round(r.right)}`,
      )

    const actions = ['Play', 'Resume', 'My list', 'Watch party']
      .map((name) =>
        [...root.querySelectorAll('a, button')].find((el) =>
          (el.textContent ?? '').trim().startsWith(name),
        ),
      )
      .filter((el): el is Element => Boolean(el))
      .map((el) => el.getBoundingClientRect())

    const img = root.querySelector('img')
    const art = (img ?? root.querySelector('[data-testid="art-fallback"]'))!
    const artBox = art.getBoundingClientRect()
    let opacity = 1
    for (let el: Element | null = art; el; el = el.parentElement) {
      opacity *= Number(getComputedStyle(el).opacity)
    }
    return {
      headingLeft: heading.left,
      headingRight: heading.right,
      outside,
      actionsLeft: Math.min(...actions.map((r) => r.left)),
      actionsRight: Math.max(...actions.map((r) => r.right)),
      art: {
        loaded: img ? img.complete && img.naturalWidth > 0 : true,
        width: artBox.width,
        height: artBox.height,
        top: artBox.top,
        opacity,
      },
    }
  }, scope)

  expect.soft(m.outside, `${where}: content outside the screen`).toEqual([])
  expect.soft(m.headingLeft, `${where}: heading left padding`).toBeGreaterThanOrEqual(12)
  expect.soft(m.headingRight, `${where}: heading right edge`).toBeLessThanOrEqual(width - 12)
  expect.soft(m.actionsLeft, `${where}: actions left padding`).toBeGreaterThanOrEqual(12)
  expect.soft(m.actionsRight, `${where}: actions right edge`).toBeLessThanOrEqual(width - 12)
  expect.soft(m.art.loaded, `${where}: artwork loaded`).toBe(true)
  expect.soft(m.art.width, `${where}: artwork width`).toBeGreaterThanOrEqual(width * 0.9)
  expect.soft(m.art.height, `${where}: artwork height`).toBeGreaterThan(120)
  expect
    .soft(m.art.top, `${where}: artwork on screen`)
    .toBeLessThan(page.viewportSize()!.height / 2)
  expect.soft(m.art.opacity, `${where}: artwork opacity`).toBe(1)
}

/** Each place a title card is tapped from, and how to get there. */
const ENTRY_POINTS: { name: string; open: (page: Page) => Promise<void> }[] = [
  { name: 'Home', open: (page) => page.goto('/home').then(() => undefined) },
  { name: 'Movies', open: (page) => page.goto('/movies').then(() => undefined) },
  { name: 'Series', open: (page) => page.goto('/series').then(() => undefined) },
  { name: 'Anime', open: (page) => page.goto('/anime').then(() => undefined) },
  { name: 'Discover', open: (page) => page.goto('/discover').then(() => undefined) },
  { name: 'Search', open: (page) => page.goto('/search?q=okada').then(() => undefined) },
  {
    name: 'My list',
    open: async (page) => {
      await page.goto('/title/okada-kings')
      await page.waitForFunction(() => document.readyState === 'complete')
      await page
        .getByRole('button', { name: /My list/ })
        .first()
        .tap()
      await page.goto('/mylist')
    },
  },
]

for (const phone of PHONES) {
  test.describe(`title view on ${phone.name}`, () => {
    if (phone.viewport) test.use({ viewport: phone.viewport })

    for (const entry of ENTRY_POINTS) {
      test(`from ${entry.name}: the modal and the full page fit the screen`, async ({
        page,
        isMobile,
      }) => {
        test.skip(!isMobile, 'Phone layout')
        await entry.open(page)
        await page.waitForFunction(() => document.readyState === 'complete')
        await page.waitForTimeout(800)
        await expectNoOverflow(page, `${entry.name} before the tap`)

        const card = page.locator('main a[href^="/title/"]').first()
        const href = (await card.getAttribute('href'))!
        await card.tap()
        await expect(page).toHaveURL(href)
        await expect(page.getByRole('dialog')).toBeVisible()
        await expectTitleView(page, 'modal', `${entry.name} → modal`)

        await page.reload()
        await expect(page.locator('main article h1')).toBeVisible()
        await page.waitForFunction(() => document.readyState === 'complete')
        await expectTitleView(page, 'page', `${entry.name} → full page`)
      })
    }
  })
}

// Every route, on both phones, signed out and signed in (D-059): no horizontal overflow, no
// control partly off screen, the last content clear of the bottom nav, opaque bars over
// content. Dynamic routes use seed data, or an unknown id where the record only exists after
// a flow (its not-found state is checked).
const PUBLIC_ROUTES = [
  '/',
  '/experience',
  '/together',
  '/technology',
  '/help',
  '/privacy',
  '/terms',
  '/creators',
  '/login',
  '/signup',
  '/forgot',
  '/reset',
  '/verify',
  '/no-connection',
]
const APP_ROUTES = [
  '/home',
  '/movies',
  '/series',
  '/anime',
  '/discover',
  '/search',
  '/search?q=okada',
  '/mylist',
  '/title/okada-kings',
  '/title/danfo-diaries',
  '/watch/okada-kings',
  '/community',
  '/groups/grp_nollywood',
  '/groups/join/unknown',
  '/parties',
  '/parties/pty_doesnotexist',
  '/clips/clip_doesnotexist',
  '/glow',
  '/notifications',
  '/offline',
  '/settings',
  '/profiles',
  '/onboarding',
  '/studio',
]
const STUDIO_ROUTES = [
  '/studio/titles',
  '/studio/processing',
  '/studio/collections',
  '/studio/users',
  '/studio/moderation',
  '/studio/audit',
  '/studio/health',
]

async function sweep(page: Page, routes: string[], who: string) {
  for (const route of routes) {
    await page.goto(route)
    await page.waitForFunction(() => document.readyState === 'complete')
    expect.soft(await layoutIssues(page), `${who} ${route}`).toEqual([])
  }
}

for (const phone of PHONES) {
  test.describe(`every route on ${phone.name}`, () => {
    if (phone.viewport) test.use({ viewport: phone.viewport })
    test.setTimeout(240_000)

    test('signed out', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'Phone layout')
      await sweep(page, [...PUBLIC_ROUTES, ...APP_ROUTES], 'signed out')
    })

    test('signed in', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'Phone layout')
      await signUp(page, { email: 'layout@example.com', name: 'Lola', next: '/home' })
      await page.goto('/title/okada-kings')
      await page.waitForFunction(() => document.readyState === 'complete')
      await page
        .getByRole('button', { name: /My list/ })
        .first()
        .tap()
      await sweep(page, APP_ROUTES, 'signed in')

      // Pages reached through the app rather than by a known id.
      await page.goto('/discover')
      await page.waitForFunction(() => document.readyState === 'complete')
      await page.locator('main a[href^="/title/"]').first().tap()
      await expect(page.getByRole('dialog')).toBeVisible()
      expect.soft(await layoutIssues(page), 'title modal').toEqual([])

      await page.goto('/parties')
      await page.getByRole('tab', { name: 'Live now' }).click()
      await page.getByRole('link', { name: 'Join' }).first().click()
      await expect(page).toHaveURL(/\/parties\/pty_/)
      expect.soft(await layoutIssues(page), 'party room').toEqual([])
    })

    test('Studio as staff', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'Phone layout')
      await signUp(page, { email: 'staff@example.com', name: 'Sade', next: '/studio' })
      await page.getByRole('button', { name: 'Preview as admin' }).click()
      expect.soft(await layoutIssues(page), 'studio overview').toEqual([])
      // The preview role lives in this page's memory, so move with Studio's own links.
      const studioNav = page.getByRole('navigation', { name: 'Studio' })
      for (const route of STUDIO_ROUTES) {
        await page.evaluate(() => scrollTo(0, 0))
        await studioNav.locator(`a[href="${route}"]`).click()
        await expect(page).toHaveURL(new RegExp(`${route}(\\?|$)`))
        expect.soft(await layoutIssues(page), `studio ${route}`).toEqual([])
      }
      await page.evaluate(() => scrollTo(0, 0))
      await studioNav.locator('a[href="/studio/titles"]').click()
      await page.locator('main a[href^="/studio/titles/ttl_"]').first().click()
      await expect(page).toHaveURL(/\/studio\/titles\/ttl_/)
      expect.soft(await layoutIssues(page), 'studio title editor').toEqual([])
    })

    test(`settings switches keep the knob inside the track, on and off`, async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'Phone layout')
      await signUp(page, { email: 'switch@example.com', name: 'Kemi', next: '/settings' })
      await page.waitForFunction(() => document.readyState === 'complete')
      const switches = page.getByRole('switch')
      expect(await switches.count()).toBeGreaterThan(1)
      const knobInside = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[role=switch]')].map((s) => {
            const track = s.querySelector('span')!.getBoundingClientRect()
            const knob = s.querySelector('span span')!.getBoundingClientRect()
            return {
              on: s.getAttribute('aria-checked'),
              inside: knob.left >= track.left + 2 && knob.right <= track.right - 2,
              onScreen: track.right <= innerWidth,
            }
          }),
        )
      for (const s of await knobInside()) expect(s).toMatchObject({ inside: true, onScreen: true })
      // Flip every switch and check the other state too.
      for (let i = 0; i < (await switches.count()); i++) {
        if (await switches.nth(i).isEnabled()) await switches.nth(i).click()
      }
      await page.waitForTimeout(300)
      for (const s of await knobInside()) expect(s).toMatchObject({ inside: true, onScreen: true })
    })
  })
}
