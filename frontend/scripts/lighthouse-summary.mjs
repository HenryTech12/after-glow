// Prints the median of each route's Lighthouse runs and every run's value (7 runs per route in
// CI, D-061) and, on GitHub Actions, adds the same table to the job summary. Reports are read,
// never changed. The Lighthouse gate (lighthouse-gate.mjs) uses `summarize` for each attempt.
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The Lighthouse reports (lhr-*.json) directly in `dir`. */
export function readReports(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.startsWith('lhr-') && f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
}

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const metrics = [
  ['LCP (ms)', (r) => r.audits['largest-contentful-paint'].numericValue, 0],
  ['TBT (ms)', (r) => r.audits['total-blocking-time'].numericValue, 0],
  ['CLS', (r) => r.audits['cumulative-layout-shift'].numericValue, 3],
  ['FCP (ms)', (r) => r.audits['first-contentful-paint'].numericValue, 0],
  ['Performance', (r) => r.categories.performance.score, 2],
  ['Accessibility', (r) => r.categories.accessibility.score, 2],
  ['Best practices', (r) => r.categories['best-practices'].score, 2],
]

/** Prints each route's medians and runs; appends the tables to the job summary on Actions. */
export function summarize(reports, note = '') {
  const byUrl = new Map()
  for (const r of reports)
    byUrl.set(r.finalDisplayedUrl, [...(byUrl.get(r.finalDisplayedUrl) ?? []), r])
  let markdown = ''
  for (const [url, runs] of byUrl) {
    const path = new URL(url).pathname
    const suffix = note ? `, ${note}` : ''
    process.stdout.write(
      `Lighthouse ${path}: median of ${runs.length} runs (mobile, simulated throttling${suffix})\n`,
    )
    markdown += `### Lighthouse ${path} (median of ${runs.length} runs${suffix})\n\n| Metric | Median | Runs |\n| --- | --- | --- |\n`
    for (const [label, read, digits] of metrics) {
      const values = runs.map(read)
      const runsText = values.map((v) => v.toFixed(digits)).join(', ')
      process.stdout.write(
        `  ${label.padEnd(15)} ${median(values).toFixed(digits).padStart(8)}   [${runsText}]\n`,
      )
      markdown += `| ${label} | ${median(values).toFixed(digits)} | ${runsText} |\n`
    }
    markdown += '\n'
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? '.lighthouseci'
  const reports = readReports(dir)
  if (reports.length === 0) {
    console.error(`No Lighthouse reports in ${dir}.`)
    process.exit(1)
  }
  summarize(reports)
}
