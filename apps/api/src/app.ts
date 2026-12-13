import { createClient } from '@supabase/supabase-js'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import { adminOnly, ownSiteOnly, requireOrganiser, type OrgVars } from './auth'
import type { Deps } from './context'
import type { Sql } from './db'
import type { Env } from './env'
import { onError } from './errors'
import { createLimiter } from './ratelimit'
import { adminRoutes } from './routes/admin'
import { bulkRoutes } from './routes/bulk'
import { accountRoutes, signInRoutes } from './routes/organiser'
import { publicRoutes } from './routes/public'
import { registrationAdminRoutes, registrationRoutes } from './routes/registrations'
import { routeMapRoutes } from './routes/route-maps'
import { settingsRoutes } from './routes/settings'
import { volunteerRoutes } from './routes/volunteers'
import { webhookRoutes } from './routes/webhooks'
import { createVault } from './services/aadhaar'
import { createConfig } from './services/config'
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
    vault: createVault(env.AADHAAR_KEY),
    config: createConfig(sql),
    limit: createLimiter(),
  }

  const app = new Hono()
  app.use(secureHeaders({ crossOriginResourcePolicy: 'cross-origin' }))
  app.use(cors({
    origin: env.WEB_ORIGIN,
    credentials: true, // the organiser session cookie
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

  // The order matters. Signing in is open; from requireOrganiser on, a session is needed;
  // from adminOnly on, the Admin role. A route added at the end is therefore protected by default.
  app.use('/organiser/*', ownSiteOnly(deps))
  app.route('/organiser', signInRoutes(deps))
  const portal = new Hono<OrgVars>()
  portal.use(requireOrganiser(deps))
  portal.get('/me', (c) => { const { email, full_name, role } = c.get('me'); return c.json({ email, full_name, role }) })
  portal.route('/', registrationRoutes(deps))
  portal.use(adminOnly)
  for (const routes of [registrationAdminRoutes, bulkRoutes, adminRoutes, routeMapRoutes, settingsRoutes, accountRoutes]) portal.route('/', routes(deps))
  app.route('/organiser', portal)
  return { app, notifier: deps.notifier, vault: deps.vault }
}
