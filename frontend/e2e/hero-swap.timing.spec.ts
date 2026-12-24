import { type Browser, devices, expect, type Page, test } from '@playwright/test'

// Home's hero paints statically and swaps in the interactive hero after `load` (D-035). The
// swap must be invisible (same layout, art and position; no flash; CLS 0) and the hero must be
// interactive within 1 s of load on the mobile profile. "Mobile profile" here means a 4x CPU
// slowdown, as in Lighthouse's mobile run, on a desktop and a Pixel 7 context. It runs in the
// serial "timing" project (playwright.config.ts), so no other test competes for the CPU. Touch
// devices have no hover tilt (spec 5.1), so on the touch project the check is that the
// interactive hero is mounted within 1 s; on desktop it is also that pointer tilt answers within
// 1 s of the first move over the poster (D-060: timed in the page, apart from page load and the
// swap, as the median of several runs after a warm-up).

declare global {
  interface Window {
    __hero: {
      cls: number
      /** Each shift: when, how much, and the elements that moved, so a failure names its cause. */
      shifts: { at: number; value: number; sources: string[] }[]
      loadAt: number
      beforeSwap: string[]
      swap: { at: number; decoded: boolean; images: number; after: string[] } | null
      /** The first pointer move over the interactive poster, and the first frame it tilts. */
      tilt: { movedAt: number; tiltedAt: number }
    }
  }
}

const HERO = 'section[aria-label="Featured titles"]'

/** Throttles the CPU as Lighthouse's mobile run does, and records the hero's timeline. */
async function instrument(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.addInitScript((hero) => {
    const state: Window['__hero'] = {
      cls: 0,
      shifts: [],
      loadAt: 0,
      beforeSwap: [],
      swap: null,
      tilt: { movedAt: 0, tiltedAt: 0 },
    }
    window.__hero = state
    // The tilt response, timed in the page so test round trips add nothing: from the first
    // pointer move over the interactive poster (the event's own timestamp) to the first frame
    // whose poster plane is transformed. Recording starts only once the interactive hero is in.
    const livePlane = () =>
      [...document.querySelectorAll<HTMLElement>(`${hero} [data-testid=poster-plane]`)].find(
        (el) => !el.closest('[inert]') && el.getClientRects().length > 0,
      )
    const watchTilt = (plane: HTMLElement) => {
      const frame = (now: number) => {
        if (getComputedStyle(plane).transform !== 'none') state.tilt.tiltedAt = now
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }
    document.addEventListener(
      'pointermove',
      (e) => {
        if (!state.swap || state.tilt.movedAt) return
        const plane = livePlane()
        const root = plane?.parentElement?.parentElement
        if (!plane || !root || !(e.target instanceof Node) || !root.contains(e.target)) return
        state.tilt.movedAt = e.timeStamp
        watchTilt(plane)
      },
      { capture: true, passive: true },
    )
    // Every hero image and the title and poster plane: tag, art and box, rounded to the pixel.
    const snapshot = () =>
      [...document.querySelectorAll(`${hero} img, ${hero} h2, ${hero} [data-testid=poster-plane]`)]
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
}

for (const device of ['Desktop Chrome', 'Pixel 7'] as const) {
  test.describe(device, () => {
    // defaultBrowserType is per project, not per group; everything else is the device.
    test.use(
      Object.fromEntries(
        Object.entries(devices[device]).filter(([key]) => key !== 'defaultBrowserType'),
      ),
    )

    test.beforeEach(async ({ page }) => instrument(page))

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

    test('pointer tilt answers within 1 s of the first move', async ({ browser, isMobile }) => {
      test.skip(isMobile, 'Touch devices have no hover tilt (spec 5.1)')
      test.setTimeout(120_000)
      // One untimed warm-up run (server routes and chunks compiled, OS caches warm), then
      // fresh contexts, so every timed run downloads and runs the tilt code as a first visit does.
      await tiltRun(browser)
      const runs: { swap: number; tilt: number }[] = []
      for (let i = 0; i < TILT_RUNS; i++) runs.push(await tiltRun(browser))
      const tilt = median(runs.map((r) => r.tilt))
      const swap = median(runs.map((r) => r.swap))
      test.info().annotations.push(
        {
          type: 'tilt ms after first move (median, runs)',
          description: `${tilt} [${runs.map((r) => r.tilt).join(', ')}]`,
        },
        {
          type: 'swap ms after load (median, runs)',
          description: `${swap} [${runs.map((r) => r.swap).join(', ')}]`,
        },
      )
      expect(tilt).toBeLessThan(1000)
      expect(swap).toBeLessThan(1000)
    })
  })
}

const TILT_RUNS = 5

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/**
 * One cold desktop visit: load Home, wait for the interactive hero and its first frame, then
 * keep moving the pointer over the poster, as a person does, until it tilts. Returns the swap
 * (load to interactive hero) and the tilt response (first move to first tilted frame) in ms.
 */
async function tiltRun(browser: Browser) {
  const desktop = Object.fromEntries(
    Object.entries(devices['Desktop Chrome']).filter(([key]) => key !== 'defaultBrowserType'),
  )
  const context = await browser.newContext(desktop)
  try {
    const page = await context.newPage()
    await instrument(page)
    await page.goto('/home', { waitUntil: 'load' })
    await expect.poll(() => page.evaluate(() => window.__hero.swap !== null)).toBe(true)
    // The swap's own frame, and one more, are page load: wait them out before the first move.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    const plane = page.locator(`${HERO} [data-testid="poster-plane"]`).filter({ visible: true })
    const box = (await plane.boundingBox())!
    const deadline = Date.now() + 5000
    for (let i = 0; Date.now() < deadline; i++) {
      const x = box.x + box.width * (0.7 + 0.2 * Math.sin(i))
      await page.mouse.move(x, box.y + box.height * 0.2)
      if (await page.evaluate(() => window.__hero.tilt.tiltedAt > 0)) break
      await page.waitForTimeout(30)
    }
    const hero = await page.evaluate(() => window.__hero)
    expect(hero.tilt.tiltedAt, 'the poster never tilted').toBeGreaterThan(0)
    return {
      swap: Math.round(hero.swap!.at - hero.loadAt),
      tilt: Math.round(hero.tilt.tiltedAt - hero.tilt.movedAt),
    }
  } finally {
    await context.close()
  }
}
