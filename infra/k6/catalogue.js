// Load test for the catalogue reads (Phase B exit criterion: p95 ≤ 200 ms per endpoint, D-067).
//
//   k6 run -e API=http://localhost:8000 -e RENDER_KEY=... infra/k6/catalogue.js
//
// Each virtual user is a separate viewer: with RENDER_KEY (the API's server-render key) it
// names its own IP and country, as the web app's server does for the viewers it renders for,
// so the per-IP search limit applies per viewer and territories vary. Queries are drawn from
// realistic sets, so the run mixes cache hits with misses (new query + territory pairs) and
// passes through cache expiry. Run it against a seeded catalogue (app.cli seed-catalogue).
import http from 'k6/http'
import { check } from 'k6'

const API = (__ENV.API || 'http://localhost:8000').replace(/\/$/, '')
const KEY = __ENV.RENDER_KEY || ''
const RATE = Number(__ENV.RATE || 60) // requests per second, all endpoints together
const DURATION = __ENV.DURATION || '60s'

const ENDPOINTS = ['home', 'facets', 'titles', 'title', 'similar', 'search', 'popular', 'people']

export const options = {
  scenarios: {
    catalogue: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 40,
      maxVUs: 200,
    },
  },
  thresholds: Object.fromEntries(
    ENDPOINTS.map((e) => [`http_req_duration{endpoint:${e}}`, ['p(95)<200']]).concat([
      ['checks', ['rate>0.99']],
    ]),
  ),
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}

const COUNTRIES = ['NG', 'NG', 'NG', 'GH', 'KE', 'ZA', 'GB', 'US', 'IN', 'KR']
const SLUGS = [
  'okada-kings',
  'eko-nights',
  'lantern-fox-of-kori',
  'owambe-season',
  'the-last-glacier',
  'paper-lanterns',
  'kano-to-cairo',
  'mama-put-millionaire',
  'iron-gate-kumasi',
  'basement-tapes',
]
const SEARCHES = [
  'okada',
  'okda kngs',
  'lagos',
  'kori',
  'seoul',
  'comedy',
  'scared',
  'ngozi',
  'omo',
  'night',
  'anime',
  'eko',
]
const BROWSE = [
  'limit=24',
  'limit=24&kind=movie',
  'limit=24&kind=series',
  'limit=24&genre=comedy',
  'limit=24&genre=drama&sort=rating',
  'limit=24&sort=newest',
  'limit=24&subtitles=yo',
  'limit=24&year_from=2020&max_runtime=120',
  'limit=24&kind=movie&min_rating=4',
  'limit=24&sort=title',
]
const PEOPLE = ['tunde-bakare-ojo', 'ifeoma-nwachukwu', 'kelechi-obiora', 'bisola-adeyemi-lawal']

const pick = (list) => list[Math.floor(Math.random() * list.length)]

function request() {
  const roll = Math.random()
  // A mix like real traffic: browsing and title pages dominate, then search.
  if (roll < 0.12) return ['home', '/home']
  if (roll < 0.18) return ['facets', '/catalogue/facets']
  if (roll < 0.4) return ['titles', `/titles?${pick(BROWSE)}`]
  if (roll < 0.62) return ['title', `/titles/${pick(SLUGS)}`]
  if (roll < 0.7) return ['similar', `/titles/${pick(SLUGS)}/similar`]
  if (roll < 0.9) return ['search', `/search?q=${encodeURIComponent(pick(SEARCHES))}`]
  if (roll < 0.95) return ['popular', '/search/popular']
  return ['people', `/people/${pick(PEOPLE)}/titles`]
}

export default function () {
  const [endpoint, path] = request()
  const headers = { Accept: 'application/json' }
  if (KEY) {
    headers['x-afterglow-render-key'] = KEY
    headers['x-afterglow-viewer-ip'] = `10.${__VU % 250}.${(__ITER >> 8) % 250}.${__ITER % 250}`
    headers['x-afterglow-viewer-country'] = pick(COUNTRIES)
  }
  const res = http.get(`${API}/api/v1${path}`, { headers, tags: { endpoint } })
  // 403 is a correct answer for a title outside the viewer's territory.
  check(res, { 'answered': (r) => r.status === 200 || (endpoint === 'title' && r.status === 403) })
}

export function handleSummary(data) {
  const rows = ENDPOINTS.map((e) => {
    const m = data.metrics[`http_req_duration{endpoint:${e}}`]
    const v = m ? m.values : {}
    const f = (x) => (x === undefined ? '-' : x.toFixed(1))
    const ok = v['p(95)'] !== undefined && v['p(95)'] < 200
    return `| ${e} | ${f(v.med)} | ${f(v['p(95)'])} | ${f(v['p(99)'])} | ${f(v.max)} | ${ok ? 'pass' : 'FAIL'} |`
  })
  const total = data.metrics.http_reqs ? data.metrics.http_reqs.values.count : 0
  const failed = data.metrics.checks ? 1 - data.metrics.checks.values.rate : 0
  const table = [
    `k6 catalogue run: ${total} requests at ${RATE}/s for ${DURATION}, ${(failed * 100).toFixed(2)}% unexpected answers`,
    '',
    '| Endpoint | Median ms | p95 ms | p99 ms | Max ms | p95 ≤ 200 ms |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
  return { stdout: table, 'k6-catalogue-summary.md': table }
}
