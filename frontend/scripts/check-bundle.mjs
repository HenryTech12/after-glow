// Fails when the JavaScript a first visit downloads exceeds the budget (gzipped).
// Budgets (gzipped), owner decisions in docs/DECISIONS.md:
// - /home: hard cap 160 KB (D-037, raised by D-041). Any increase must be justified in DECISIONS.md first.
// - every other route: 200 KB until the end of Increment 3, then 150 KB before Phase B (D-007).
// Starts the production server, reads each route's <script src> tags, gzips every chunk.
// Lazy chunks (R3F, player, motion features) are not in the initial HTML, so they are excluded.
import { spawn } from 'node:child_process'
import { brotliCompressSync, gzipSync } from 'node:zlib'

const DEFAULT_BUDGET_KB = Number(process.env.JS_BUDGET_KB ?? 200)
/** Route-specific hard caps; a route not listed gets the default. */
// Measured hard caps (D-037, D-041, D-056, D-057): the measured size plus 1 KB, rounded up to
// the next whole KB. Any increase is justified in docs/DECISIONS.md.
const ROUTE_BUDGETS_KB = {
  '/home': 160,
  '/title/okada-kings': 162,
  '/movies': 163,
  '/search': 164,
  '/mylist': 162,
  '/watch/okada-kings': 166,
}
const budgetFor = (route) => ROUTE_BUDGETS_KB[route] ?? DEFAULT_BUDGET_KB
const ROUTES = (
  process.env.BUNDLE_ROUTES ??
  '/home,/movies,/search,/mylist,/title/okada-kings,/watch/okada-kings,/login,/signup,/profiles,/onboarding,/settings,/parties,/notifications,/community,/glow,/offline,/studio,/,/technology'
).split(',')
const PORT = Number(process.env.BUNDLE_PORT ?? 3199)
const base = `http://localhost:${PORT}`

const server = spawn('pnpm', ['exec', 'next', 'start', '--port', String(PORT)], {
  stdio: 'ignore',
  detached: true,
})
const stop = () => {
  try {
    process.kill(-server.pid, 'SIGTERM')
  } catch {
    // already stopped
  }
}

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}${ROUTES[0]}`)
      if (res.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('Server did not start')
}

let failed = false
try {
  await waitForServer()
  for (const route of ROUTES) {
    const html = await (await fetch(`${base}${route}`)).text()
    // noModule scripts (Next's legacy polyfills) are skipped by every browser that runs modules,
    // so they are not part of what a modern first visit downloads.
    const tags = [...html.matchAll(/<script[^>]+src="([^"]+)"[^>]*>/g)]
    const skipped = tags.filter((m) => /\snomodule/i.test(m[0])).map((m) => m[1])
    const srcs = [...new Set(tags.filter((m) => !/\snomodule/i.test(m[0])).map((m) => m[1]))]
    let total = 0
    let totalBr = 0
    const rows = []
    for (const src of srcs) {
      const body = Buffer.from(await (await fetch(new URL(src, base))).arrayBuffer())
      const gz = gzipSync(body, { level: 9 }).length
      total += gz
      totalBr += brotliCompressSync(body).length
      rows.push([src.split('/').pop(), (gz / 1024).toFixed(1)])
    }
    const totalKb = total / 1024
    const budget = budgetFor(route)
    const ok = totalKb <= budget
    failed ||= !ok
    console.warn(
      `\n${route}: ${totalKb.toFixed(1)} KB gzipped JS (${total} B), ${(totalBr / 1024).toFixed(1)} KB brotli (${srcs.length} files), gzip budget ${budget} KB ${ok ? 'OK' : 'EXCEEDED'}`,
    )
    for (const [name, kb] of rows.sort((a, b) => Number(b[1]) - Number(a[1]))) {
      console.warn(`  ${kb.padStart(7)} KB  ${name}`)
    }
    for (const src of skipped) console.warn(`  (not counted, noModule) ${src.split('/').pop()}`)
  }
} finally {
  stop()
}
process.exit(failed ? 1 : 0)
