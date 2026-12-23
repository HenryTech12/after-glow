// Renders the placeholder frames for the scroll journeys (spec 9) into public/journeys
// (git-ignored): FRAME_COUNT WebP frames at 960×540 for scrubbing, and STILL_COUNT smaller stills
// for Data Saver, slow networks and reduced motion. Skipped when nothing changed.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

import {
  FRAME_COUNT,
  JOURNEY_IDS,
  renderJourneyFrame,
  STILL_COUNT,
} from '../lib/journeys/frames.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = `${root}public/journeys`
const source = await readFile(`${root}lib/journeys/frames.ts`, 'utf8')
const hash = createHash('sha256').update(source).digest('hex').slice(0, 16)
const stamp = `${out}/.hash`
if (existsSync(stamp) && (await readFile(stamp, 'utf8')) === hash) process.exit(0)

const started = Date.now()
for (const id of JOURNEY_IDS) {
  await mkdir(`${out}/${id}`, { recursive: true })
  const jobs = []
  for (let i = 0; i < FRAME_COUNT; i++) {
    const svg = renderJourneyFrame(id, i / (FRAME_COUNT - 1))
    jobs.push(
      sharp(Buffer.from(svg))
        .webp({ quality: 58, effort: 4 })
        .toFile(`${out}/${id}/f${String(i).padStart(3, '0')}.webp`),
    )
  }
  for (let i = 0; i < STILL_COUNT; i++) {
    const svg = renderJourneyFrame(id, i / (STILL_COUNT - 1))
    jobs.push(
      sharp(Buffer.from(svg))
        .resize(640)
        .webp({ quality: 55, effort: 4 })
        .toFile(`${out}/${id}/s${String(i).padStart(2, '0')}.webp`),
    )
  }
  await Promise.all(jobs)
}
await writeFile(stamp, hash)
console.warn(
  `journeys: rendered ${JOURNEY_IDS.length} × ${FRAME_COUNT} frames in ${Date.now() - started} ms`,
)
