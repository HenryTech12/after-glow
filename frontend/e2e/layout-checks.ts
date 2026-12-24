import type { Page } from '@playwright/test'

// Phone layout checks (D-058, D-059), run in the page. Each returns a list of problems, empty
// when the page is fine, so a failure names the element and its position.

/** No horizontal overflow; no control, or part of one, outside the screen or its own box. */
function controlsAndOverflow(screenWidth: number): string[] {
  const vw = window.innerWidth
  const issues: string[] = []
  if (vw !== screenWidth) issues.push(`layout viewport ${vw}px wide on a ${screenWidth}px screen`)
  const sw = document.documentElement.scrollWidth
  if (sw > vw) issues.push(`page scroll width ${sw}px > ${vw}px`)

  const visible = (el: Element) => {
    for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)
        return false
      if (a.getAttribute('aria-hidden') === 'true' || a.hasAttribute('inert')) return false
      if (a.classList.contains('sr-only')) return false
    }
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  }
  const main = document.querySelector('main')
  // In a horizontal scroller (a row, a tab strip) partial clipping is by design.
  const inScroller = (el: Element) => {
    for (let a = el.parentElement; a && a !== main && a !== document.body; a = a.parentElement) {
      if (getComputedStyle(a).overflowX !== 'visible') return true
    }
    return false
  }
  const label = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32)}"`

  const controls = document.querySelectorAll(
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=switch], [role=tab], [role=slider]',
  )
  for (const el of controls) {
    if (!visible(el) || inScroller(el)) continue
    const r = el.getBoundingClientRect()
    if (r.left < -0.5 || r.right > vw + 0.5) {
      issues.push(`control cut off: ${label(el)} at x ${Math.round(r.left)}–${Math.round(r.right)}`)
    }
    for (const part of el.querySelectorAll('*')) {
      if (!visible(part)) continue
      const p = part.getBoundingClientRect()
      if (p.left < r.left - 1 || p.right > r.right + 1 || p.left < -0.5 || p.right > vw + 0.5) {
        issues.push(
          `part of ${label(el)} outside it: ${part.tagName.toLowerCase()} at x ${Math.round(p.left)}–${Math.round(p.right)}, control ${Math.round(r.left)}–${Math.round(r.right)}`,
        )
        break
      }
    }
    if (el.getAttribute('role') === 'switch') {
      const track = el.querySelector('span')
      const knob = track?.querySelector('span')
      if (track && knob) {
        const t = track.getBoundingClientRect()
        const k = knob.getBoundingClientRect()
        if (k.left < t.left - 0.5 || k.right > t.right + 0.5) {
          issues.push(
            `switch knob outside its track: ${label(el)} (${el.getAttribute('aria-checked')}) knob ${Math.round(k.left)}–${Math.round(k.right)}, track ${Math.round(t.left)}–${Math.round(t.right)}`,
          )
        }
      }
    }
  }
  return issues
}

/** The fixed header and bottom nav, while content scrolls under them, hide it. */
function barsOpaque(): string[] {
  const alpha = (c: string) => {
    const m = c.match(/rgba?\(([^)]+)\)/)
    if (!m) return 0
    const parts = (m[1] ?? '').split(/[ ,/]+/).filter(Boolean)
    return parts.length > 3 ? Number(parts[3]) : 1
  }
  const header = [...document.querySelectorAll('header')].find(
    (h) => getComputedStyle(h).position === 'fixed',
  )
  const nav = [...document.querySelectorAll('nav')].find((n) => {
    const r = n.getBoundingClientRect()
    return getComputedStyle(n).position === 'fixed' && r.height > 0 && r.bottom >= innerHeight - 1
  })
  const issues: string[] = []
  for (const [name, el] of [
    ['header', header],
    ['bottom nav', nav],
  ] as const) {
    if (!el) continue
    const a = alpha(getComputedStyle(el).backgroundColor)
    if (a < 0.9) issues.push(`${name} shows content through it: background opacity ${a}`)
  }
  return issues
}

/** At the end of the page, the last content sits fully above the bottom nav (or screen edge). */
function lastContentClear(): string[] {
  const nav = [...document.querySelectorAll('nav')].find((n) => {
    const r = n.getBoundingClientRect()
    return getComputedStyle(n).position === 'fixed' && r.height > 0 && r.bottom >= innerHeight - 1
  })
  const limit = nav ? nav.getBoundingClientRect().top : innerHeight
  const leaves = ['IMG', 'BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'svg', 'VIDEO', 'CANVAS']
  let worst: { bottom: number; what: string } | null = null
  for (const el of document.body.querySelectorAll('*')) {
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())
    if (!leaves.includes(el.tagName) && !hasText) continue
    let shown = true
    let clip = Infinity
    for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        Number(cs.opacity) === 0 ||
        cs.position === 'fixed' ||
        cs.position === 'sticky' ||
        a.getAttribute('aria-hidden') === 'true' ||
        a.classList.contains('sr-only') ||
        a.getAttribute('role') === 'dialog'
      ) {
        shown = false
        break
      }
      if (a !== el && a !== document.body && cs.overflowY !== 'visible') {
        clip = Math.min(clip, a.getBoundingClientRect().bottom)
      }
    }
    if (!shown) continue
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || r.top >= clip) continue
    const bottom = Math.min(r.bottom, clip)
    if (!worst || bottom > worst.bottom) {
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()
      worst = {
        bottom,
        what: `${el.tagName.toLowerCase()} "${text.replace(/\s+/g, ' ').slice(0, 30)}"`,
      }
    }
  }
  return worst && worst.bottom > limit + 0.5
    ? [
        `last content hidden under the ${nav ? 'bottom nav' : 'screen edge'}: ${worst.what} ends at ${Math.round(worst.bottom)}, visible area ends at ${Math.round(limit)}`,
      ]
    : []
}

/**
 * All four checks on the current page: at the top, halfway down (bars over content), and at
 * the end once lazy content has stopped loading. Returns the problems found, deduplicated.
 */
export async function layoutIssues(page: Page): Promise<string[]> {
  const width = page.viewportSize()!.width
  const issues = new Set<string>()
  const add = (list: string[]) => list.forEach((i) => issues.add(i))
  await page.waitForTimeout(600)
  add(await page.evaluate(controlsAndOverflow, width))

  const room = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  if (room > 40) {
    await page.evaluate((y) => scrollTo(0, y), Math.round(room / 2))
    await page.waitForTimeout(400)
    add(await page.evaluate(controlsAndOverflow, width))
    add(await page.evaluate(barsOpaque))
  }

  for (let i = 0, last = -1; i < 12; i++) {
    const height = await page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight)
      return document.documentElement.scrollHeight
    })
    await page.waitForTimeout(500)
    if (height === last) break
    last = height
  }
  add(await page.evaluate(controlsAndOverflow, width))
  add(await page.evaluate(lastContentClear))
  return [...issues]
}
