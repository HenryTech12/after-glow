import { devices, expect, test } from '@playwright/test'

// Home's hero paints statically and swaps in the interactive hero after `load` (D-035). The
// swap must be invisible (same layout, art and position; no flash; CLS 0) and the hero must be
// interactive within 1 s of load on the mobile profile. "Mobile profile" here means a 4x CPU
// slowdown, as in Lighthouse's mobile run, on a desktop and a Pixel 7 context. It runs in the
// serial "timing" project (playwright.config.ts), so no other test competes for the CPU. Touch devices have no hover tilt
// (spec 5.1), so on the touch project the check is that the interactive hero is mounted within
// 1 s; on desktop it is also that pointer tilt answers within 1 s.

declare global {
  interface Window {
    __hero: {
      cls: number
      /** Each shift: when, how much, and the elements that moved, so a failure names its cause. */
      shifts: { at: number; value: number; sources: string[] }[]
      loadAt: number
      beforeSwap: string[]
      swap: { at: number; decoded: boolean; images: number; after: string[] } | null
    }
  }
}

const HERO = 'section[aria-label="Featured titles"]'

for (const device of ['Desktop Chrome', 'Pixel 7'] as const) {
  test.describe(device, () => {
    // defaultBrowserType is per project, not per group; everything else is the device.
    test.use(
      Object.fromEntries(
        Object.entries(devices[device]).filter(([key]) => key !== 'defaultBrowserType'),
      ),
    )

    test.beforeEach(async ({ page, context }) => {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
      await page.addInitScript((hero) => {
        const state: Window['__hero'] = {
          cls: 0,
          shifts: [],
          loadAt: 0,
          beforeSwap: [],
          swap: null,
        }
        window.__hero = state
        // Every hero image and the title and poster plane: tag, art and box, rounded to the pixel.
        const snapshot = () =>
          [
            ...document.querySelectorAll(
              `${hero} img, ${hero} h2, ${hero} [data-testid=poster-plane]`,
            ),
          ]
            .filter((el) => !el.closest('[inert]'))
            .map((el) => {
              const r = el.getBoundingClientRect()
              const box = [r.x, r.y, r.width, r.height].map(Math.round).join(',')
              return `${el.tagName} ${el.getAttribute('src') ?? ''} ${box}`
            })
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as (PerformanceEntry & {
            value: number
            hadRecentInput: boolean
            sources?: {
              node: Node | null
              previousRect: DOMRectReadOnly
              currentRect: DOMRectReadOnly
            }[]
          })[]) {
            if (entry.hadRecentInput) continue
            state.cls += entry.value
            state.shifts.push({
              at: Math.round(entry.startTime),
              value: entry.value,
              sources: (entry.sources ?? []).map((src) => {
                const el = src.node instanceof Element ? src.node : src.node?.parentElement
                const name = el
                  ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${[...el.classList].slice(0, 4).join('.')} in ${el.closest('section[aria-label]')?.getAttribute('aria-label') ?? el.closest('[id]')?.id ?? 'page'}`
                  : 'text'
                const r = (x: DOMRectReadOnly) =>
                  [x.x, x.y, x.width, x.height].map(Math.round).join(',')
                return `${name}: ${r(src.previousRect)} -> ${r(src.currentRect)}`
              }),
            })
          }
        }).observe({ type: 'layout-shift', buffered: true })
        document.addEventListener('DOMContentLoaded', () => {
          // The swap is the commit that removes the static hero and shows the interactive one.
          // Mutation callbacks run before the next paint, so this sees the frame the swap paints.
          new MutationObserver((mutations) => {
            for (const m of mutations) {
              for (const node of m.removedNodes) {
                if (!(node instanceof HTMLElement) || !node.matches(hero)) continue
                const images = [...document.querySelectorAll<HTMLImageElement>(`${hero} img`)]
                state.swap = {
                  at: performance.now(),
                  decoded: images.every((img) => img.complete && img.naturalWidth > 0),
                  images: images.length,
                  after: snapshot(),
                }
              }
            }
          }).observe(document.body, { childList: true, subtree: true })
        })
        window.addEventListener('load', () => {
          state.loadAt = performance.now()
          state.beforeSwap = snapshot()
        })
      }, HERO)
    })

    test('the hero swaps to interactive within 1 s of load, invisibly', async ({ page }) => {
      await page.goto('/home', { waitUntil: 'load' })
      await expect.poll(() => page.evaluate(() => window.__hero.swap !== null)).toBe(true)
      // Let any late layout shift be recorded.
      await page.waitForTimeout(500)
      const hero = await page.evaluate(() => window.__hero)

      test.info().annotations.push({ type: 'cls', description: JSON.stringify(hero.shifts) })
      const swapMs = Math.round(hero.swap!.at - hero.loadAt)
      test.info().annotations.push({ type: 'swap ms after load', description: String(swapMs) })
      expect(swapMs).toBeLessThan(1000)
      expect(hero.beforeSwap.length).toBeGreaterThan(4)
      expect(hero.swap!.after).toEqual(hero.beforeSwap)
      expect(hero.swap!.images).toBeGreaterThan(0)
      expect(hero.swap!.decoded).toBe(true)
      expect(hero.cls, JSON.stringify(hero.shifts, null, 1)).toBe(0)
    })

    test('pointer tilt answers within 1 s of load', async ({ page, isMobile }) => {
      test.skip(isMobile, 'Touch devices have no hover tilt (spec 5.1)')
      await page.goto('/home', { waitUntil: 'load' })
      // The visible hero only: for a moment the interactive one is mounted, hidden, over it.
      const plane = page.locator(`${HERO} [data-testid="poster-plane"]`).filter({ visible: true })
      const box = (await plane.boundingBox())!
      let tiltedAt = 0
      const deadline = Date.now() + 3000
      while (!tiltedAt && Date.now() < deadline) {
        await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.1)
        await page.waitForTimeout(30)
        tiltedAt = await plane.evaluate((el) =>
          getComputedStyle(el).transform === 'none' ? 0 : performance.now(),
        )
      }
      const loadAt = await page.evaluate(() => window.__hero.loadAt)
      expect(tiltedAt).toBeGreaterThan(0)
      const tiltMs = Math.round(tiltedAt - loadAt)
      test.info().annotations.push({ type: 'tilt ms after load', description: String(tiltMs) })
      expect(tiltMs).toBeLessThan(1000)
    })
  })
}
