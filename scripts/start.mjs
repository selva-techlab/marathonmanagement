/**
 * Runs the website and the API as one hosted service (Render). Next.js listens on
 * $PORT and forwards /api/* to the API, which only this machine can reach.
 *   DEMO=1  starts the API with sample data and stand-ins for Razorpay, Supabase and WhatsApp.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const root = new URL('..', import.meta.url)
const demo = process.env.DEMO === '1'
const port = process.env.PORT ?? '3000'
const site = (process.env.WEB_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/, '')
const nextCli = createRequire(new URL('apps/web/package.json', root)).resolve('next/dist/bin/next')

const run = (name, args, dir, env) => {
  const child = spawn(process.execPath, args, { cwd: new URL(dir, root), env: { ...process.env, ...env }, stdio: 'inherit' })
  child.on('error', (e) => { console.error(`[${name}]`, e.message); stop(1) })
  // Half a service is worse than a restart: if either part ends, end both and let the host start again.
  child.on('exit', (code) => { if (!stopping) { console.error(`[${name}] ended with code ${code}`); stop(1) } })
  return child
}

let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  const alive = children.filter((c) => c.exitCode === null && c.signalCode === null)
  if (!alive.length) process.exit(code)
  let left = alive.length
  for (const c of alive) {
    c.once('exit', () => { if (!--left) process.exit(code) })
    c.kill('SIGTERM')
  }
  setTimeout(() => process.exit(code), 20_000).unref()
}

const children = []
children.push(run('api', demo ? ['--import', 'tsx', 'test/demo.ts'] : ['dist/index.js'], 'apps/api/', {
  PORT: '8787', HOST: '127.0.0.1', WEB_ORIGIN: site, PUBLIC_API_URL: process.env.PUBLIC_API_URL || `${site}/api`,
}))
children.push(run('web', [nextCli, 'start', '-p', port], 'apps/web/', {}))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))
