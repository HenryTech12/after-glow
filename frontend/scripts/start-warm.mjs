// Starts the production server for Lighthouse and warms it before the first measured run
// (D-036). A cold `next start` compiles nothing, but its first requests still load route code,
// read the prerendered pages and fill caches, which showed up in CI as one slow run in five
// (TBT 2145 ms, LCP 2.1 s). This requests each warm-up path a few times, then prints the ready
// line that lighthouserc.json waits for. The server keeps running until Lighthouse stops it.
//
//   node scripts/start-warm.mjs <port> [path ...]     default path: /home
import { spawn } from 'node:child_process'

const port = Number(process.argv[2] ?? 3500)
const paths = process.argv.length > 3 ? process.argv.slice(3) : ['/home']
const ROUNDS = 3
const READY_LINE = 'Server warmed'

const server = spawn('pnpm', ['exec', 'next', 'start', '--port', String(port)], {
  stdio: ['ignore', 'pipe', 'inherit'],
})
// Pass the server's output through, but not its own "Ready" line: Lighthouse must wait for
// the warm-up, not for the server.
server.stdout.on('data', (chunk) => {
  process.stderr.write(String(chunk).replace(/Ready/g, 'Started'))
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.kill(signal)
    process.exit(0)
  })
}
server.on('exit', (code) => process.exit(code ?? 1))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    await res.arrayBuffer()
    return res.ok
  } catch {
    return false
  }
}

async function warm() {
  const base = `http://localhost:${port}`
  const deadline = Date.now() + 60_000
  while (!(await fetchOk(`${base}${paths[0]}`))) {
    if (Date.now() > deadline) throw new Error(`Server on port ${port} did not answer in 60 s`)
    await sleep(250)
  }
  for (let round = 0; round < ROUNDS; round++) {
    for (const path of paths) {
      if (!(await fetchOk(`${base}${path}`))) throw new Error(`Warm-up request to ${path} failed`)
    }
  }
  process.stdout.write(`${READY_LINE} (${paths.join(', ')} x${ROUNDS})\n`)
}

warm().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  server.kill('SIGTERM')
  process.exit(1)
})
