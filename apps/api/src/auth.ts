import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { VolunteerRole } from '@marathon/shared'
import { createMiddleware } from 'hono/factory'
import { sign, verify } from 'hono/jwt'
import type { Deps } from './context'
import { ApiError } from './errors'

const scryptAsync = promisify(scrypt) as (pin: string, salt: string, len: number) => Promise<Buffer>

export async function hashPin(pin: string) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await scryptAsync(pin, salt, 32)).toString('hex')}`
}
export async function pinMatches(pin: string, stored: string) {
  const [salt, hash] = stored.split(':') as [string, string]
  return timingSafeEqual(await scryptAsync(pin, salt, 32), Buffer.from(hash, 'hex'))
}

const bearer = (header: string | undefined) => {
  if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.')
  return header.slice(7)
}

// ------------------------------------------------------------- organizers -----
export type AdminVars = { Variables: { admin: string } }

/** A valid Supabase Auth session whose user is listed in admin_users. */
export function requireAdmin({ supabase, sql }: Deps) {
  // Remembered for a minute, so a dashboard load does not call Supabase Auth ten times.
  const cache = new Map<string, { email: string; until: number }>()
  return createMiddleware<AdminVars>(async (c, next) => {
    const token = bearer(c.req.header('authorization'))
    const key = createHash('sha256').update(token).digest('hex')
    let hit = cache.get(key)
    if (!hit || hit.until < Date.now()) {
      const { data, error } = await supabase.auth.getUser(token)
      if (error || !data.user) throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Your session has ended. Sign in again.')
      const [row] = await sql`select email from admin_users where user_id = ${data.user.id}`
      if (!row) throw new ApiError(403, 'NOT_AN_ORGANIZER', 'This account has no organizer access.')
      hit = { email: row.email, until: Date.now() + 60_000 }
      if (cache.size > 500) cache.clear()
      cache.set(key, hit)
    }
    c.set('admin', hit.email)
    await next()
  })
}

// ------------------------------------------------------------- volunteers -----
const TOKEN_DAYS = 5 // outlasts the expo, so nobody is signed out while offline

export const volunteerToken = (secret: string, id: string) =>
  sign({ sub: id, aud: 'volunteer', exp: Math.floor(Date.now() / 1000) + TOKEN_DAYS * 86400 }, secret, 'HS256')

export type VolunteerVars = { Variables: { volunteerId: string } }

export function requireVolunteer({ env, sql }: Deps, roles: VolunteerRole[]) {
  return createMiddleware<VolunteerVars>(async (c, next) => {
    const token = bearer(c.req.header('authorization'))
    let id: string
    try {
      id = String((await verify(token, env.VOLUNTEER_TOKEN_SECRET, { alg: 'HS256', aud: 'volunteer' })).sub)
    } catch {
      throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Sign in again to keep syncing.')
    }
    // Checked on every call, so an organizer can cut off a lost phone at once.
    const [v] = await sql`select role, status from volunteers where id = ${id}`
    if (v?.status !== 'APPROVED') throw new ApiError(401, 'SIGN_IN_REQUIRED', 'An organizer has removed this volunteer’s access.')
    if (!roles.includes(v.role)) throw new ApiError(403, 'WRONG_ROLE', 'Only bib and T-shirt counter volunteers can use the scanner.')
    c.set('volunteerId', id)
    await next()
  })
}
