import { cleanName, SCANNER_ROLES, VOLUNTEER_ROLES, type VolunteerRole } from '@marathon/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { hashPin, pinMatches, requireVolunteer, volunteerToken, type VolunteerVars } from '../auth'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { phoneSchema, sizeSchema } from '../http'
import { perIp } from '../ratelimit'

const PAGE = 1000
const pin = z.string().regex(/^\d{6}$/, 'The PIN has 6 digits')

export function volunteerRoutes(deps: Deps) {
  const { env, sql } = deps
  const app = new Hono()

  app.post('/volunteers', perIp(deps, 'volunteer', 100, 15), async (c) => {
    const v = z.object({
      full_name: z.string().transform(cleanName).pipe(z.string().min(2).max(100)),
      phone: phoneSchema,
      pin,
      role: z.enum(Object.keys(VOLUNTEER_ROLES) as [VolunteerRole, ...VolunteerRole[]]),
    }).parse(await c.req.json())
    const [row] = await sql`
      insert into volunteers (full_name, phone, role, pin_hash)
      values (${v.full_name}, ${v.phone}, ${v.role}, ${await hashPin(v.pin)})
      on conflict (phone) do nothing returning id`
    if (!row) throw new ApiError(409, 'ALREADY_REGISTERED', 'This mobile number is already registered as a volunteer.')
    return c.json({ status: 'PENDING' }, 201)
  })

  app.post('/volunteers/login', perIp(deps, 'volunteer-login', 100, 15), async (c) => {
    const body = z.object({ phone: phoneSchema, pin }).parse(await c.req.json())
    const [v] = await sql`
      select id, full_name, role, status, pin_hash, coalesce(locked_until > now(), false) as locked
      from volunteers where phone = ${body.phone}`
    if (v?.locked) throw new ApiError(429, 'LOCKED', 'Too many wrong PINs. Try again in 15 minutes.')
    if (!v || !(await pinMatches(body.pin, v.pin_hash))) {
      if (v) await sql`
        update volunteers set failed_attempts = (failed_attempts + 1) % 5,
          locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' end
        where id = ${v.id}`
      throw new ApiError(401, 'WRONG_PIN', 'The mobile number or PIN is wrong.')
    }
    if (v.status !== 'APPROVED')
      throw new ApiError(403, 'NOT_APPROVED', v.status === 'PENDING'
        ? 'An organiser has not approved you yet.' : 'An organiser declined this registration.')
    if (!SCANNER_ROLES.includes(v.role))
      throw new ApiError(403, 'WRONG_ROLE', 'You are approved. The scanner is only for bib and T-shirt counters.')
    await sql`update volunteers set failed_attempts = 0, locked_until = null where id = ${v.id}`
    return c.json({
      token: await volunteerToken(env.VOLUNTEER_TOKEN_SECRET, v.id),
      volunteer: { id: v.id, full_name: v.full_name, role: v.role },
    })
  })

  // ------------------------------------------------------------------ expo ---
  const expo = new Hono<VolunteerVars>()
  expo.use(requireVolunteer(deps, SCANNER_ROLES))

  /**
   * Pages through confirmed runners in update order. Call again with the returned
   * cursor while `more` is true. The first call of each later sync adds start=1,
   * which steps back 2 minutes: a transaction that began earlier can commit after
   * this phone has already read past its timestamp.
   */
  expo.get('/runners', async (c) => {
    const cursor = c.req.query('cursor') ?? ''
    const [since = '', afterId = ''] = cursor.split('|')
    const valid = !Number.isNaN(Date.parse(since)) && z.uuid().safeParse(afterId).success
    const condition = !valid ? sql`true`
      : c.req.query('start') === '1' ? sql`p.updated_at > ${since}::text::timestamptz - interval '2 minutes'`
      : sql`(p.updated_at, p.id) > (${since}::text::timestamptz, ${afterId}::uuid)`
    const runners = await sql`
      select p.id, o.order_code, o.master_qr_token as master_token, p.qr_token, p.full_name, p.gender, p.aadhaar_last4,
             c.code as category_code, p.bib_number, p.tshirt_size, p.tshirt_status, p.distributed_size,
             p.bib_collected_at, p.tshirt_collected_at, p.updated_at::text as updated_at
      from participants p join registration_orders o on o.id = p.order_id join race_categories c on c.id = p.category_id
      where p.state = 'CONFIRMED' and ${condition}
      order by p.updated_at, p.id limit ${PAGE}`
    const stock = await sql`select size, available, physical_remaining from tshirt_reconciliation where active order by sort_order, size`
    const last = runners.at(-1)
    return c.json({ runners, stock, cursor: last ? `${last.updated_at}|${last.id}` : cursor, more: runners.length === PAGE })
  })

  expo.post('/handovers', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const { events } = z.object({
      events: z.array(z.object({
        client_event_id: z.uuid(),
        participant_id: z.uuid(),
        action: z.enum(['HANDOVER', 'EXCHANGE']),
        bib_handed: z.boolean(),
        tshirt_size: sizeSchema.nullable(),
        handed_over_at: z.iso.datetime(),
      })).min(1).max(100),
    }).parse(await c.req.json())
    const [row] = await withRetry(() => sql`select record_kit_handovers(${sql.json(events as never)}, ${c.get('volunteerId')}) as r`)
    return c.json({ results: row!.r })
  })

  app.route('/expo', expo)
  return app
}
