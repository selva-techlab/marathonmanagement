import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { Env } from './env'
import { ApiError } from './errors'

const MINUTE = 60_000

/** Counts in memory: right for one API process. Running several multiplies the limits by that number. */
export function createLimiter() {
  const hits = new Map<string, { n: number; until: number }>()
  return (key: string, max: number, windowMs: number) => {
    const now = Date.now()
    if (hits.size > 20_000) for (const [k, h] of hits) if (h.until < now) hits.delete(k)
    let hit = hits.get(key)
    if (!hit || hit.until < now) hits.set(key, hit = { n: 0, until: now + windowMs })
    if (++hit.n > max) {
      const minutes = Math.ceil((hit.until - now) / MINUTE)
      throw new ApiError(429, 'TOO_MANY_REQUESTS', `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`)
    }
  }
}
export type Limiter = ReturnType<typeof createLimiter>

/** CLIENT_IP_HEADER names the header the host overwrites; without it, the last proxy's word is taken. */
export function clientIp(c: Context, env: Env) {
  const named = env.CLIENT_IP_HEADER && c.req.header(env.CLIENT_IP_HEADER)
  const forwarded = named || c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
  if (forwarded) return forwarded
  try { return getConnInfo(c).remote.address ?? 'unknown' } catch { return 'unknown' }
}

/** Generous, because Indian mobile networks put many phones behind one address. */
export const perIp = (deps: { env: Env; limit: Limiter }, name: string, max: number, minutes: number) =>
  createMiddleware(async (c, next) => {
    deps.limit(`${name}:${clientIp(c, deps.env)}`, max, minutes * MINUTE)
    await next()
  })
