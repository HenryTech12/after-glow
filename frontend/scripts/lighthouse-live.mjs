// Lighthouse on the live build (NEXT_PUBLIC_API_LIVE_AREAS=auth,catalogue against the seeded
// API): /home, /title and /movies, 7 runs each after a discarded warm-up run, on the same mobile
// profile as the gate. Report only (D-069): every route's medians and runs go to the job summary,
// and nothing is asserted yet. The gate (lighthouse-gate.mjs) stays on the mock build.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { readReports, summarize } from './lighthouse-summary.mjs'

const CONFIG = '--config=lighthouserc.live.json'
const OUT = 'lighthouse-live'
const COLLECTED = '.lighthouseci'
const config = JSON.parse(readFileSync('lighthouserc.live.json', 'utf8'))
const slug = (url) => new URL(url).pathname.replace(/^\/|\/$/g, '').replace(/\//g, '_') || 'root'

function lhci(args) {
  const result = spawnSync('pnpm', ['exec', 'lhci', ...args], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`lhci ${args[0]} failed`)
}

rmSync(COLLECTED, { recursive: true, force: true })
rmSync(OUT, { recursive: true, force: true })
lhci(['collect', CONFIG, '--numberOfRuns=1'])
rmSync(COLLECTED, { recursive: true, force: true })
lhci(['collect', CONFIG])
for (const file of readdirSync(COLLECTED)) {
  if (!file.startsWith('lhr-') || !file.endsWith('.json')) continue
  const path = join(COLLECTED, file)
  const dir = join(OUT, slug(JSON.parse(readFileSync(path, 'utf8')).finalDisplayedUrl))
  mkdirSync(dir, { recursive: true })
  renameSync(path, join(dir, file))
}
rmSync(COLLECTED, { recursive: true, force: true })
for (const url of config.ci.collect.url) {
  summarize(readReports(join(OUT, slug(url))), 'live build, report only')
}
