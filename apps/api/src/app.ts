import { createClient } from '@supabase/supabase-js'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import type { Deps } from './context'
import type { Sql } from './db'
import type { Env } from './env'
import { onError } from './errors'
import { adminRoutes } from './routes/admin'
import { publicRoutes } from './routes/public'
import { volunteerRoutes } from './routes/volunteers'
import { webhookRoutes } from './routes/webhooks'
import { createNotifier } from './services/notifications'
import { createRazorpay } from './services/razorpay'
import { createWhatsApp } from './services/whatsapp'

export function createApp(env: Env, sql: Sql) {
  const deps: Deps = {
    env,
    sql,
    supabase: createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } }),
    razorpay: createRazorpay(env),
    notifier: createNotifier(sql, env, createWhatsApp(env)),
  }

  const app = new Hono()
  app.use(secureHeaders({ crossOriginResourcePolicy: 'cross-origin' }))
  app.use(cors({
    origin: env.WEB_ORIGIN,
    allowHeaders: ['authorization', 'content-type'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    maxAge: 86400, // a cached preflight saves a round trip per request on slow links
  }))
  app.onError(onError)
  app.notFound((c) => c.json({ code: 'NOT_FOUND', message: 'Not found.' }, 404))

  app.get('/healthz', async (c) => {
    await sql`select 1`
    return c.json({ ok: true })
  })
  app.route('/', publicRoutes(deps))
  app.route('/', webhookRoutes(deps))
  app.route('/', volunteerRoutes(deps))
  app.route('/admin', adminRoutes(deps))
  return { app, notifier: deps.notifier }
}
