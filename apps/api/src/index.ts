import { serve } from '@hono/node-server'
import { createApp } from './app'
import { connect } from './db'
import { loadEnv } from './env'

const env = loadEnv()
const sql = connect(env.DATABASE_URL, env.DATABASE_POOL_SIZE)
const { app, notifier, vault } = createApp(env, sql)
await vault.check(sql)

const server = serve({ fetch: app.fetch, port: env.PORT, hostname: env.HOST }, ({ port }) =>
  console.log(`Marathon API on port ${port} (WhatsApp: ${env.WHATSAPP_PROVIDER})`))

// Picks up failed or interrupted WhatsApp messages.
const timer = setInterval(() => void notifier.kick(), 30_000)
void notifier.kick()

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer)
    server.close(async () => {
      await sql.end({ timeout: 5 })
      process.exit(0)
    })
  })
}
