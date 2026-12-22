// Exports original procedural artwork for every seed title into public/art (git-ignored):
// layered SVGs for Poster3D and the hero stage, plus AVIF/WebP scene rasters at 1x/2x/3x.
// Unchanged titles are skipped (content hash), so repeated dev/build runs are fast.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

import {
  ART_VERSION,
  RASTER_FORMATS,
  RASTER_WIDTHS,
  SVG_FILES,
  describeArt,
  renderScene,
  renderSvg,
} from '../lib/art/index.ts'
import { SAMPLE_ART } from '../lib/art/samples.ts'
import { SEED_TITLES } from '../mocks/data/seed.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const outRoot = `${root}public/art`
const manifestPath = `${outRoot}/manifest.json`

const manifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, 'utf8')) : {}
// Every catalogue title plus the gallery samples (deduplicated by slug).
const seeds = [
  ...new Map(
    [...SEED_TITLES.map((t) => ({ slug: t.slug, title: t.title, ...t.art })), ...SAMPLE_ART].map(
      (seed) => [seed.slug, seed],
    ),
  ).values(),
]
let rendered = 0

for (const seed of seeds) {
  const art = describeArt(seed)
  const files = {}
  for (const [aspect, groups] of Object.entries(SVG_FILES)) {
    for (const [name, layers] of Object.entries(groups)) {
      files[`${aspect}-${name}.svg`] = renderSvg(art, aspect, layers)
    }
  }
  const scenes = { poster: renderScene(art, 'poster'), backdrop: renderScene(art, 'backdrop') }
  const hash = createHash('sha256')
    .update(String(ART_VERSION))
    .update(JSON.stringify(files))
    .update(JSON.stringify(scenes))
    .digest('hex')
    .slice(0, 16)

  const dir = `${outRoot}/${seed.slug}`
  const expected = [
    ...Object.keys(files),
    ...Object.entries(RASTER_WIDTHS).flatMap(([aspect, widths]) =>
      widths.flatMap((w) => RASTER_FORMATS.map((f) => `${aspect}-${w}.${f}`)),
    ),
  ]
  if (manifest[seed.slug] === hash && expected.every((f) => existsSync(`${dir}/${f}`))) continue

  await mkdir(dir, { recursive: true })
  await Promise.all(Object.entries(files).map(([name, svg]) => writeFile(`${dir}/${name}`, svg)))
  for (const [aspect, widths] of Object.entries(RASTER_WIDTHS)) {
    const svg = Buffer.from(scenes[aspect])
    for (const width of widths) {
      const base = sharp(svg, { density: 300 }).resize({ width })
      await base.clone().avif({ quality: 50, effort: 3 }).toFile(`${dir}/${aspect}-${width}.avif`)
      await base.clone().webp({ quality: 72 }).toFile(`${dir}/${aspect}-${width}.webp`)
    }
  }
  manifest[seed.slug] = hash
  rendered += 1
}

await mkdir(outRoot, { recursive: true })
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.warn(`Art: ${rendered} rendered, ${seeds.length - rendered} unchanged (${outRoot})`)
