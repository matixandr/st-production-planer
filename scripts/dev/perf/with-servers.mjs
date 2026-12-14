// Runs a command with the builds that performance tests compare served for as long as it runs,
// so a test does not depend on servers somebody started hours ago:
//   node scripts/dev/perf/with-servers.mjs node scripts/dev/perf/final-load.mjs
//
// Serves, each only while nothing else answers on that port:
//   http://127.0.0.1:3001  out/                 the current production build (npm run build)
//   http://127.0.0.1:3002  .cache/out-baseline  the build to compare against ("before")
//   http://127.0.0.1:3003  .cache/out-after     a frozen copy of the build under test ("after")
// Folders that do not exist are skipped. Several of these can run at once: when the one serving a
// port exits, another takes the port over within half a second.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const BUILDS = [
  [3001, 'out'],
  [3002, '.cache/out-baseline'],
  [3003, '.cache/out-after'],
].filter(([, folder]) => fs.existsSync(path.join(ROOT, folder, 'index.html')))

const [command, ...args] = process.argv.slice(2)
if (!command) {
  console.error('usage: node scripts/dev/perf/with-servers.mjs <command> [arguments]')
  process.exit(2)
}

const answers = (port) =>
  new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/favicon.ico', timeout: 2000 }, (res) => {
      res.resume()
      resolve(true)
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
  })

const servers = new Map()
let stopping = false
async function keepServed() {
  for (const [port, folder] of BUILDS) {
    if (stopping || servers.has(port) || (await answers(port))) continue
    // Loses the race for the port quietly when another copy of this script got there first.
    const child = spawn(process.execPath, [path.join(HERE, '..', 'serve-static.mjs'), path.join(ROOT, folder), String(port)], { stdio: 'ignore' })
    servers.set(port, child)
    child.on('exit', () => servers.delete(port))
  }
}

await keepServed()
const watch = setInterval(keepServed, 500)
for (let tries = 0; tries < 40; tries++) {
  const up = await Promise.all(BUILDS.map(([port]) => answers(port)))
  if (up.every(Boolean)) break
  await new Promise((resolve) => setTimeout(resolve, 250))
}

const stop = (code) => {
  stopping = true
  clearInterval(watch)
  for (const child of servers.values()) child.kill()
  process.exit(code)
}
const run = spawn(command, args, { stdio: 'inherit', cwd: process.cwd(), shell: process.platform === 'win32' && !path.isAbsolute(command) })
run.on('exit', (code) => stop(code ?? 1))
run.on('error', (error) => {
  console.error(`could not run ${command}: ${error.message}`)
  stop(1)
})
process.on('SIGINT', () => stop(130))
process.on('SIGTERM', () => stop(143))
