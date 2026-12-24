// The CI Lighthouse gate (D-061). Collects every URL in lighthouserc.json (7 runs each, after
// the workflow's discarded warm-up run), then asserts each route on its own against the budgets
// in lighthouserc.json. A route that fails is measured once more, after its own discarded
// warm-up run, and the job fails only if that second measurement fails too. Budgets are never
// relaxed between attempts. Every attempt's medians and runs go to the job summary, so variance
// stays visible; reports are kept in lighthouse-runs/<attempt>/<route>/ for the artifact.
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { readReports, summarize } from './lighthouse-summary.mjs'

const OUT = 'lighthouse-runs'
const COLLECTED = '.lighthouseci'
const config = JSON.parse(readFileSync('lighthouserc.json', 'utf8'))
const urls = config.ci.collect.url

const slug = (url) => new URL(url).pathname.replace(/^\/|\/$/g, '').replace(/\//g, '_') || 'root'
const log = (line) => {
  process.stdout.write(`${line}\n`)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`)
}

function lhci(args) {
  const result = spawnSync('pnpm', ['exec', 'lhci', ...args], { stdio: 'inherit' })
  return result.status === 0
}

/** Collects `runs` runs of each URL and files the reports by route under OUT/<attempt>/. */
function collect(attempt, targets, runs) {
  const ok = lhci(['collect', ...targets.map((u) => `--url=${u}`), `--numberOfRuns=${runs}`])
  if (!ok) throw new Error(`lhci collect failed (${attempt})`)
  for (const file of readdirSync(COLLECTED)) {
    if (!file.startsWith('lhr-')) continue
    const path = join(COLLECTED, file)
    if (file.endsWith('.json')) {
      const url = JSON.parse(readFileSync(path, 'utf8')).finalDisplayedUrl
      const dir = join(OUT, attempt, slug(url))
      mkdirSync(dir, { recursive: true })
      renameSync(path, join(dir, file))
      const html = path.replace(/\.json$/, '.html')
      try {
        renameSync(html, join(dir, file.replace(/\.json$/, '.html')))
      } catch {
        // Lighthouse wrote no HTML report for this run; the JSON is what counts.
      }
    }
  }
  rmSync(COLLECTED, { recursive: true, force: true })
}

/** Asserts one route's runs against lighthouserc.json's budgets for that route. */
function passes(attempt, url) {
  return lhci(['assert', `--lhr=${join(OUT, attempt, slug(url))}`])
}

rmSync(OUT, { recursive: true, force: true })
collect('attempt-1', urls, config.ci.collect.numberOfRuns)
const failed = []
for (const url of urls) {
  summarize(readReports(join(OUT, 'attempt-1', slug(url))), 'first measurement')
  const ok = passes('attempt-1', url)
  log(`${ok ? 'PASS' : 'FAIL'} ${new URL(url).pathname} (first measurement)`)
  if (!ok) failed.push(url)
}

const stillFailing = []
for (const url of failed) {
  log(`Re-measuring ${new URL(url).pathname} once, after a discarded warm-up run.`)
  lhci(['collect', `--url=${url}`, '--numberOfRuns=1'])
  rmSync(COLLECTED, { recursive: true, force: true })
  collect('attempt-2', [url], config.ci.collect.numberOfRuns)
  summarize(readReports(join(OUT, 'attempt-2', slug(url))), 're-measurement')
  const ok = passes('attempt-2', url)
  log(`${ok ? 'PASS' : 'FAIL'} ${new URL(url).pathname} (re-measurement)`)
  if (!ok) stillFailing.push(url)
}

if (stillFailing.length) {
  log(
    `Lighthouse budgets failed twice on: ${stillFailing.map((u) => new URL(u).pathname).join(', ')}`,
  )
  process.exit(1)
}
log(failed.length ? 'Lighthouse budgets met (after re-measuring).' : 'Lighthouse budgets met.')
