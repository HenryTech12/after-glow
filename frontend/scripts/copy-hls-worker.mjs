// Copies hls.js's worker build to public/vendor/hls.worker.<version>.js (git-ignored), for
// `workerPath` (D-077). The ESM build of hls.js only demuxes and remuxes in a web worker when
// it is given a worker file; without one, all of that runs on the main thread. The version in
// the name keeps the worker in step with the library and lets it be cached for good.
import { copyFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(await readFile(require.resolve('hls.js/package.json'), 'utf8'))
const out = `${root}public/vendor`
const name = `hls.worker.${pkg.version}.js`
await mkdir(out, { recursive: true })
for (const file of await readdir(out)) {
  if (file.startsWith('hls.worker.') && file !== name) await rm(`${out}/${file}`)
}
await copyFile(require.resolve('hls.js/dist/hls.worker.js'), `${out}/${name}`)
