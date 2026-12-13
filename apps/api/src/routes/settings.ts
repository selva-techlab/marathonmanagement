import { Hono } from 'hono'
import { z } from 'zod'
import type { OrgVars } from '../auth'
import type { Deps } from '../context'
import { ApiError } from '../errors'
import { audit, sizeSchema } from '../http'

const date = z.iso.date()
const eventSchema = z.object({
  event_name: z.string().trim().min(2, 'Enter the event name').max(100),
  event_date: date,
  venue: z.string().trim().min(2, 'Enter the venue').max(200),
  expo_info: z.string().trim().max(500),
  registration_open: z.boolean(),
  registration_opens: date.nullable(),
  registration_closes: date.nullable(),
  bank_details: z.object({
    account_name: z.string().trim().max(100), account_number: z.string().trim().max(40), ifsc: z.string().trim().toUpperCase().max(15), bank: z.string().trim().max(100),
  }),
}).refine((e) => !e.registration_opens || !e.registration_closes || e.registration_closes >= e.registration_opens,
  { path: ['registration_closes'], message: 'The closing date is before the opening date' })

const categorySchema = z.object({
  title: z.string().trim().min(1, 'Enter a description').max(60),
  min_age: z.number().int().min(3).max(100), max_age: z.number().int().min(3).max(100),
  fee_paise: z.number().int().min(100, 'The fee must be at least ₹1').max(10_000_000),
  active: z.boolean().default(true),
}).refine((x) => x.max_age >= x.min_age, { path: ['max_age'], message: 'The highest age is below the lowest age' })
const places = z.number().int().min(0).max(50_000)

/** Admin only: event details, categories with fees and ages, T-shirt sizes. */
export function settingsRoutes({ sql, config }: Deps) {
  const app = new Hono<OrgVars>()
  const changed = async (actor: string, what: string, detail: object) => {
    config.reset()
    await audit(sql, actor, 'CHANGE_SETTINGS', what, detail)
  }

  app.get('/settings', async (c) => {
    const [[event], categories, sizes] = await Promise.all([
      sql`select event_name, event_date, venue, expo_info, registration_open, registration_opens, registration_closes, bank_details from event_settings`,
      sql`select c.code, c.title, c.min_age, c.max_age, c.fee_paise, c.active, count(b.bib_number) as places, count(*) filter (where b.status = 'ASSIGNED') as taken
          from race_categories c left join bib_inventory b on b.category_id = c.id group by c.id order by c.sort_order, c.id`,
      sql`select size, active from tshirt_inventory order by sort_order, size`,
    ])
    return c.json({ event, categories, sizes })
  })

  app.put('/settings/event', async (c) => {
    const { bank_details, ...e } = eventSchema.parse(await c.req.json())
    await sql`update event_settings set ${sql(e)}, bank_details = ${sql.json(bank_details)} where id = 1`
    await changed(c.get('actor'), 'event', e)
    return c.json({ ok: true })
  })

  app.post('/settings/categories', async (c) => {
    const raw = await c.req.json()
    const category = categorySchema.parse(raw)
    const b = z.object({
      code: z.string().trim().toUpperCase().regex(/^[0-9A-Z.]{1,10}$/, 'Use a short name such as 5K'),
      bib_prefix: z.string().trim().toUpperCase().regex(/^[A-Z]{1,3}$/, 'The bib prefix is 1 to 3 letters'), places: places.min(1, 'Enter the number of places'),
    }).parse(raw)
    await sql.begin(async (tx) => {
      const [used] = await tx`select 1 from bib_inventory where regexp_replace(bib_number, '[0-9]+$', '') = ${b.bib_prefix} limit 1`
      if (used) throw new ApiError(409, 'PREFIX_USED', `Bibs starting with ${b.bib_prefix} already belong to another category.`)
      const [row] = await tx`insert into race_categories ${tx({ ...category, code: b.code, sort_order: 50 })} on conflict (code) do nothing returning id`
      if (!row) throw new ApiError(409, 'CATEGORY_EXISTS', 'This category already exists.')
      await tx`select add_places(${b.code}, ${b.bib_prefix}, ${b.places})`
    })
    await changed(c.get('actor'), b.code, { ...category, ...b })
    return c.json({ ok: true }, 201)
  })

  app.put('/settings/categories/:code', async (c) => {
    const raw = await c.req.json(), code = c.req.param('code')
    const b = categorySchema.parse(raw), more = z.object({ add_places: places.default(0) }).parse(raw).add_places
    const [row] = await sql`update race_categories set ${sql(b)} where code = ${code} returning id`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Category not found.')
    if (more) await sql`select add_places(${code}, null, ${more})`
    await changed(c.get('actor'), code, { ...b, add_places: more })
    return c.json({ ok: true })
  })

  /** The whole list, in display order. Sizes left out are switched off, never deleted: people may have registered in them. */
  app.put('/settings/sizes', async (c) => {
    const { sizes } = z.object({ sizes: z.array(sizeSchema).min(1, 'Keep at least one size').max(30) }).parse(await c.req.json())
    const list = [...new Set(sizes)]
    await sql.begin(async (tx) => {
      await tx`update tshirt_inventory set active = false where size <> all(${list}::text[])`
      for (const [i, size] of list.entries())
        await tx`insert into tshirt_inventory (size, sort_order) values (${size}, ${i + 1}) on conflict (size) do update set active = true, sort_order = ${i + 1}`
    })
    await changed(c.get('actor'), 'sizes', { sizes: list })
    return c.json({ ok: true })
  })
  return app
}
