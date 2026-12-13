import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { VolunteerRole } from '@marathon/shared'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { sign, verify } from 'hono/jwt'
import type { Deps } from './context'
import type { Env } from './env'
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

// ------------------------------------------------------------- organisers -----
export type Role = 'ADMIN' | 'VOLUNTEER'
export interface Organiser { user_id: string; email: string; full_name: string; role: Role }
export type OrgVars = { Variables: { me: Organiser; actor: string } }

const COOKIE = 'organiser'
const SESSION_HOURS = 12
const sha = (token: string) => createHash('sha256').update(token).digest('hex')
const cookieOptions = (env: Env) =>
  ({ path: '/', httpOnly: true, secure: env.WEB_ORIGIN.startsWith('https:'), sameSite: 'Strict', maxAge: SESSION_HOURS * 3600 }) as const

/** The browser gets a random token it cannot read from a script; the table keeps only its hash. */
export async function startSession(c: Context, { sql, env }: Deps, userId: string) {
  const token = randomBytes(32).toString('base64url')
  await sql`delete from organiser_sessions where expires_at < now()`
  await sql`insert into organiser_sessions (token_hash, user_id, expires_at)
    values (${sha(token)}, ${userId}, now() + make_interval(hours => ${SESSION_HOURS}))`
  setCookie(c, COOKIE, token, cookieOptions(env))
}
export async function endSession(c: Context, { sql, env }: Deps) {
  const token = getCookie(c, COOKIE)
  if (token) await sql`delete from organiser_sessions where token_hash = ${sha(token)}`
  deleteCookie(c, COOKIE, cookieOptions(env))
}

/** For every organiser address, sign-in and sign-out included. */
export const ownSiteOnly = ({ env }: Deps) => createMiddleware(async (c, next) => {
  // SameSite=Strict already keeps other sites out; this covers a sibling subdomain.
  const origin = c.req.header('origin')
  if (origin && origin !== env.WEB_ORIGIN && c.req.method !== 'GET') throw new ApiError(403, 'WRONG_ORIGIN', 'This request did not come from the organiser portal.')
  await next()
})

/** Checked in the database on every call, so removing an organiser takes effect at once. */
export const requireOrganiser = ({ sql }: Deps) => createMiddleware<OrgVars>(async (c, next) => {
  const token = getCookie(c, COOKIE)
  const [me] = token ? await sql<Organiser[]>`
    select o.user_id, o.email, o.full_name, o.role from organiser_sessions s join organisers o using (user_id)
    where s.token_hash = ${sha(token)} and s.expires_at > now() and o.active` : []
  if (!me) throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.')
  c.set('me', me)
  c.set('actor', me.email)
  c.header('cache-control', 'no-store')
  await next()
})
export const adminOnly = createMiddleware<OrgVars>(async (c, next) => {
  if (c.get('me').role !== 'ADMIN') throw new ApiError(403, 'ADMIN_ONLY', 'Only an Admin can do this.')
  await next()
})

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
    // Checked on every call, so an organiser can cut off a lost phone at once.
    const [v] = await sql`select role, status from volunteers where id = ${id}`
    if (v?.status !== 'APPROVED') throw new ApiError(401, 'SIGN_IN_REQUIRED', 'An organiser has removed this volunteer’s access.')
    if (!roles.includes(v.role)) throw new ApiError(403, 'WRONG_ROLE', 'Only bib and T-shirt counter volunteers can use the scanner.')
    c.set('volunteerId', id)
    await next()
  })
}
