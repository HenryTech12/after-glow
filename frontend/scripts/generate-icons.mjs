// Renders the PWA PNG icons from public/icon.svg. Run after changing the icon: pnpm icons
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = fileURLToPath(new URL('..', import.meta.url))
const svg = await readFile(`${root}public/icon.svg`)
const out = `${root}public/icons`
await mkdir(out, { recursive: true })

const render = (size, file) =>
  sharp(svg, { density: 384 }).resize(size, size).png().toFile(`${out}/${file}`)

await render(192, 'icon-192.png')
await render(512, 'icon-512.png')
await render(180, 'apple-touch-icon.png')

// Maskable: full-bleed background, orb kept inside the 80% safe zone.
const maskable = Buffer.from(
  svg
    .toString()
    .replace('rx="112"', 'rx="0"')
    .replace('r="200"', 'r="160"')
    .replace('r="118"', 'r="96"'),
)
await sharp(maskable, { density: 384 }).resize(512, 512).png().toFile(`${out}/maskable-512.png`)
console.warn('Icons written to public/icons')
