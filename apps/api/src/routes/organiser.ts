import { createHash } from 'node:crypto'
import { cleanName } from '@marathon/shared'
import { createClient } from '@supabase/supabase-js'
import { Hono } from 'hono'
import { z } from 'zod'
import { endSession, startSession, type OrgVars } from '../auth'
import type { Deps } from '../context'
import { ApiError } from '../errors'
import { audit, uuid } from '../http'
import { perIp } from '../ratelimit'

const email = z.email('Enter an email address').transform((s) => s.toLowerCase())
const newPassword = z.string().min(10, 'Use at least 10 characters').max(72, 'Use at most 72 characters')

/** Open to everyone, so every one of these is rate-limited. Supabase Auth keeps the passwords. */
export function signInRoutes(deps: Deps) {
  const { env, sql, supabase, limit } = deps
  const app = new Hono()
  // Signing in changes the client it is called on, so never use the shared one.
  const freshAuth = () => createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } }).auth

  app.post('/login', perIp(deps, 'login', 30, 15), async (c) => {
    const b = z.object({ email, password: z.string().min(1).max(200) }).parse(await c.req.json())
    limit(`login:${createHash('sha256').update(b.email).digest('hex')}`, 8, 15 * 60_000)
    const { data, error } = await freshAuth().signInWithPassword(b)
    if (error && (error.status ?? 500) >= 500) throw new Error(`Supabase Auth: ${error.message}`)
    const [me] = data.user ? await sql`select user_id, email, full_name, role from organisers where user_id = ${data.user.id} and active` : []
    // One answer for every failure, so nobody can find out which emails are organisers.
    if (!me) throw new ApiError(401, 'WRONG_LOGIN', 'The email or password is wrong.')
    await startSession(c, deps, me.user_id)
    await audit(sql, me.email, 'SIGN_IN', null)
    return c.json({ email: me.email, full_name: me.full_name, role: me.role })
  })

  app.post('/logout', async (c) => { await endSession(c, deps); return c.json({ ok: true }) })

  app.post('/forgot-password', perIp(deps, 'forgot', 10, 15), async (c) => {
    const b = z.object({ email }).parse(await c.req.json())
    limit(`forgot:${b.email}`, 3, 60 * 60_000)
    // Not awaited: the reply must not reveal, by its wording or its timing, whether the account exists.
    void (async () => {
      const [row] = await sql`select 1 from organisers where lower(email) = ${b.email} and active`
      if (!row) return
      const { error } = await supabase.auth.resetPasswordForEmail(b.email, { redirectTo: `${env.WEB_ORIGIN}/organiser/reset` })
      if (error) throw error
    })().catch((e) => console.error('[auth] reset email failed:', (e as Error).message))
    return c.json({ ok: true })
  })

  /** `token` comes from the link in the email. Every existing session of this organiser ends. */
  app.post('/reset-password', perIp(deps, 'reset', 10, 15), async (c) => {
    const b = z.object({ token: z.string().min(1), password: newPassword }).parse(await c.req.json())
    const { data } = await supabase.auth.getUser(b.token)
    const [me] = data.user ? await sql`select user_id, email from organisers where user_id = ${data.user.id} and active` : []
    if (!me) throw new ApiError(401, 'LINK_EXPIRED', 'This link has expired. Ask for a new one.')
    const { error } = await supabase.auth.admin.updateUserById(me.user_id, { password: b.password })
    if (error) throw new ApiError(422, 'PASSWORD_REFUSED', error.message)
    await sql`delete from organiser_sessions where user_id = ${me.user_id}`
    await audit(sql, me.email, 'RESET_PASSWORD', null)
    return c.json({ ok: true })
  })
  return app
}

/** Admin only: organiser accounts and the activity log. */
export function accountRoutes({ sql, supabase }: Deps) {
  const app = new Hono<OrgVars>()
  const role = z.enum(['ADMIN', 'VOLUNTEER'])

  app.get('/organisers', async (c) =>
    c.json({ organisers: await sql`select user_id, email, full_name, role, created_at, added_by from organisers where active order by created_at` }))

  app.post('/organisers', async (c) => {
    const b = z.object({
      email, password: newPassword, role,
      full_name: z.string().transform(cleanName).pipe(z.string().min(2, 'Enter the name').max(100)),
    }).parse(await c.req.json())
    const [old] = await sql`select user_id, active from organisers where lower(email) = ${b.email}`
    if (old?.active) throw new ApiError(409, 'ALREADY_ORGANISER', 'This email already has an organiser account.')
    // Someone removed earlier and added back keeps the same login.
    const { data, error } = old
      ? await supabase.auth.admin.updateUserById(old.user_id, { password: b.password })
      : await supabase.auth.admin.createUser({ email: b.email, password: b.password, email_confirm: true })
    if (error) throw new ApiError(422, 'ACCOUNT_REFUSED', error.message)
    await sql`insert into organisers ${sql({ user_id: data.user.id, email: b.email, full_name: b.full_name, role: b.role, added_by: c.get('actor') })}
      on conflict (user_id) do update set active = true, role = excluded.role, full_name = excluded.full_name, added_by = excluded.added_by`
    await audit(sql, c.get('actor'), 'ADD_ORGANISER', b.email, { role: b.role })
    return c.json({ ok: true }, 201)
  })

  // Nobody can remove or demote themselves, so there is always an Admin left.
  const someoneElse = (param: string, myId: string) => {
    if (uuid(param) === myId) throw new ApiError(409, 'YOURSELF', 'You cannot change your own access. Ask another Admin.')
    return param
  }
  app.patch('/organisers/:id', async (c) => {
    const b = z.object({ role }).parse(await c.req.json())
    const id = someoneElse(c.req.param('id'), c.get('me').user_id)
    const [row] = await sql`update organisers set role = ${b.role} where user_id = ${id} and active returning email`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Organiser not found.')
    await audit(sql, c.get('actor'), 'CHANGE_ROLE', row.email, b)
    return c.json({ ok: true })
  })
  app.delete('/organisers/:id', async (c) => {
    const id = someoneElse(c.req.param('id'), c.get('me').user_id)
    const [row] = await sql`update organisers set active = false where user_id = ${id} and active returning email`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Organiser not found.')
    await sql`delete from organiser_sessions where user_id = ${id}`
    await audit(sql, c.get('actor'), 'REMOVE_ORGANISER', row.email)
    return c.json({ ok: true })
  })

  app.get('/audit', async (c) => c.json({ entries: await sql`select id, at, actor, action, entity_id, detail from audit_logs order by id desc limit 300` }))
  return app
}
