// After `next build`: a live build (staging, production) must not carry the mock API (D-093).
// Scans every emitted JavaScript file, browser and server, for strings that exist only in the
// mock modules. A mock build must contain them, so the markers cannot silently go stale.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const MARKERS = [
  '[mock api] handler failed', // mocks/transport.ts
  'No mock is registered for', // mocks/transport.ts
  'Nairobi Half Life 2', // mocks/data/requests.ts (sample demand, preview only)
]
const ROOT = new URL('../.next/', import.meta.url).pathname
const live = process.env.NEXT_PUBLIC_API_MODE === 'live'

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'cache') continue
      yield* files(path)
    } else if (/\.(m?js|cjs)$/.test(entry.name)) {
      yield path
    }
  }
}

const found = new Map()
for await (const path of files(ROOT)) {
  const text = await readFile(path, 'utf8')
  for (const marker of MARKERS) {
    if (text.includes(marker))
      found.set(marker, [...(found.get(marker) ?? []), path.slice(ROOT.length)])
  }
}

if (live) {
  if (found.size) {
    console.error('✗ Mock API code found in a live build:')
    for (const [marker, paths] of found)
      console.error(`  "${marker}" in ${paths.slice(0, 3).join(', ')}`)
    process.exit(1)
  }
  process.stdout.write('✓ Live build: no mock API code in .next' + '\n')
} else {
  const missing = MARKERS.filter((m) => !found.has(m))
  if (missing.length) {
    console.error(
      `✗ Mock build lacks the markers ${missing.join(', ')}: update scripts/check-no-mock.mjs`,
    )
    process.exit(1)
  }
  process.stdout.write('✓ Mock build: markers present (the live check can see mock code)' + '\n')
}
