import { randomUUID } from 'node:crypto'
import { cleanName, cleanPhone, maskedAadhaar, toCsv, validateRunner, type Runner, type RunnerField } from '@marathon/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import type { OrgVars } from '../auth'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { audit, sendFile, sizeSchema, uuid, xlsxFile, XLSX_TYPE } from '../http'

const PAGE = 50
const STATUSES = { PAID: 'Paid', FREE: 'Free entry', PENDING: 'Not paid', INVOICE_DUE: 'Invoice due', REFUND_DUE: 'Refund due' } as const
const GENDER: Record<string, string> = { M: 'Male', F: 'Female', O: 'Other' }

const queryParts = ({ sql }: Deps) => {
  const status = sql`case when p.state = 'CONFIRMED' then case when o.payment_method = 'FREE' then 'FREE' else 'PAID' end
    when p.state = 'DUPLICATE' then 'REFUND_DUE' when o.status = 'AWAITING_BANK_APPROVAL' then 'INVOICE_DUE' else 'PENDING' end`
  const tables = sql`participants p join registration_orders o on o.id = p.order_id join race_categories c on c.id = p.category_id
    left join institutions i on i.id = p.institution_id`
  /** The table and the download share this, so a download is always what the screen shows. Expired attempts are left out. */
  const where = (query: Record<string, string | undefined>) => {
    const f = z.object({
      q: z.string().trim().max(100).default(''), category: z.string().default(''), gender: z.string().default(''), size: z.string().default(''),
      status: z.string().default(''), source: z.string().default(''), institution: z.union([z.literal(''), z.uuid()]).default(''),
    }).parse(query)
    const compact = f.q.replace(/[\s-]/g, '').toUpperCase(), like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    return sql`p.state <> 'RELEASED'
      ${f.q ? sql`and (p.full_name ilike ${like} or p.registration_no = ${compact} or p.bib_number = ${compact} or o.order_code = ${compact}
        ${/^\d{4}$/.test(compact) ? sql`or p.aadhaar_last4 = ${compact}` : sql``}
        ${/^\d{4,10}$/.test(compact) ? sql`or p.phone like ${compact + '%'} or o.payer_phone like ${compact + '%'}` : sql``})` : sql``}
      ${f.category ? sql`and c.code = ${f.category}` : sql``}
      ${f.gender ? sql`and p.gender = ${f.gender}` : sql``}
      ${f.size ? sql`and p.tshirt_size = ${f.size}` : sql``}
      ${f.source ? sql`and p.registration_source = ${f.source}` : sql``}
      ${f.institution ? sql`and p.institution_id = ${f.institution}` : sql``}
      ${f.status ? sql`and ${status} = ${f.status}` : sql``}`
  }
  return { status, tables, where }
}

/** Every organiser: read, and hand out kits. Aadhaar stays masked unless an Admin opens one person. */
export function registrationRoutes(deps: Deps) {
  const { sql } = deps
  const { status, tables, where } = queryParts(deps)
  const app = new Hono<OrgVars>()

  app.get('/dashboard', async (c) => {
    const [[totals], categories, genders, sizes, days] = await Promise.all([
      sql`select count(*) filter (where p.state = 'CONFIRMED') as confirmed,
            count(*) filter (where p.state = 'HELD') as pending,
            count(*) filter (where p.state = 'CONFIRMED' and p.registration_source = 'bulk') as bulk,
            count(*) filter (where p.bib_collected_at is not null) as kits,
            count(*) filter (where p.tshirt_status = 'SIZE_SWAP_REQUIRED') as size_swaps,
            (select coalesce(array_agg(size order by sort_order), '{}') from tshirt_reconciliation where is_low and active) as low_sizes
          from participants p`,
      sql`select c.code as label, count(p.id) as n, (select count(*) from bib_inventory b where b.category_id = c.id) as places
          from race_categories c left join participants p on p.category_id = c.id and p.state = 'CONFIRMED'
          group by c.id having c.active or count(p.id) > 0 order by c.sort_order, c.id`,
      sql`select gender as label, count(*) as n from participants where state = 'CONFIRMED' group by 1 order by 2 desc`,
      sql`select t.size as label, count(p.id) as n from tshirt_inventory t left join participants p on p.tshirt_size = t.size and p.state = 'CONFIRMED'
          group by t.size having t.active or count(p.id) > 0 order by t.sort_order, t.size`,
      // Every day from the first registration (at most 60 days back), including empty ones.
      sql`with d as (select (created_at at time zone 'Asia/Kolkata')::date as day, count(*) as n from participants where state = 'CONFIRMED' group by 1),
            t as (select (now() at time zone 'Asia/Kolkata')::date as today)
          select g::date as day, coalesce(d.n, 0) as n
          from t, generate_series(greatest(coalesce((select min(day) from d), today), today - 59)::timestamp, today::timestamp, interval '1 day') g
          left join d on d.day = g::date order by 1`,
    ])
    const summary = { totals, categories, sizes, days, genders: genders.map((g) => ({ label: GENDER[g.label], n: g.n })), money: null as unknown }
    if (c.get('me').role === 'ADMIN') {
      const [[ledger], [orders]] = await Promise.all([
        sql`select * from ledger_summary`,
        sql`select coalesce(sum(total_amount_paise) filter (where status = 'CONFIRMED'), 0) as collected,
              coalesce(sum(total_amount_paise) filter (where status = 'AWAITING_BANK_APPROVAL'), 0) as invoices_due,
              coalesce(sum(total_amount_paise) filter (where status = 'PENDING_PAYMENT'), 0) as unfinished,
              count(*) filter (where status = 'AWAITING_BANK_APPROVAL') as invoices,
              count(*) filter (where attention_reason is not null) as flagged,
              (select count(*) from notifications where status = 'FAILED') as whatsapp_failed,
              (select count(*) from volunteers where status = 'PENDING') as volunteers_waiting
            from registration_orders`,
      ])
      summary.money = { ...orders, ledger }
    }
    return c.json(summary)
  })

  app.get('/registrations', async (c) => {
    const page = Math.max(1, Math.floor(Number(c.req.query('page'))) || 1), filter = where(c.req.query())
    const [rows, [count], categories, sizes, institutions] = await Promise.all([
      sql`select p.id, p.registration_no, p.full_name, p.aadhaar_last4, p.dob, p.gender, c.code as category, p.tshirt_size, p.phone, p.bib_number,
            ${status} as payment, i.name as institution, p.bib_collected_at is not null as bib_given, p.tshirt_collected_at is not null as tshirt_given
          from ${tables} where ${filter} order by p.created_at desc, p.registration_no desc limit ${PAGE} offset ${(page - 1) * PAGE}`,
      sql`select count(*) as n from ${tables} where ${filter}`,
      sql`select code from race_categories order by sort_order, id`,
      sql`select size from tshirt_inventory order by sort_order, size`,
      sql`select id, name from institutions order by name`,
    ])
    return c.json({
      rows, total: count!.n, page, pages: Math.max(1, Math.ceil(count!.n / PAGE)),
      options: { categories: categories.map((x) => x.code), sizes: sizes.map((x) => x.size), institutions, statuses: STATUSES },
    })
  })

  app.get('/registrations/:id', async (c) => {
    const id = uuid(c.req.param('id'))
    const [p] = await sql`
      select p.id, p.registration_no, p.full_name, p.aadhaar, p.aadhaar_last4, p.dob, p.gender, c.code as category_code, p.tshirt_size, p.tshirt_status,
             p.distributed_size, coalesce(p.blood_group, '') as blood_group, p.phone, p.emergency_name, p.emergency_phone, p.bib_number,
             p.bib_collected_at, p.tshirt_collected_at, p.registration_source, p.created_at, p.group_id, i.name as institution,
             o.order_code, o.payment_method, ${status} as payment
      from ${tables} where p.id = ${id}`
    if (!p) throw new ApiError(404, 'NOT_FOUND', 'Registration not found.')
    const [family, history] = await Promise.all([
      p.group_id ? sql`select id, registration_no, full_name from participants where group_id = ${p.group_id} and id <> ${id} order by position` : [],
      sql`select at, actor, action, detail from audit_logs where entity_id = ${p.registration_no} and action <> 'VIEW_AADHAAR' order by id desc limit 50`,
    ])
    const full = c.get('me').role === 'ADMIN' && p.aadhaar
    if (full) await audit(sql, c.get('actor'), 'VIEW_AADHAAR', p.registration_no)
    return c.json({ ...p, aadhaar: full ? deps.vault.decrypt(p.aadhaar) : maskedAadhaar(p.aadhaar_last4), family, history })
  })

  /** Kit counter. Uses the same function as the offline scanner, so the two can never count a T-shirt twice. */
  app.post('/registrations/:id/check-in', async (c) => {
    const id = uuid(c.req.param('id'))
    const b = z.object({ bib: z.boolean(), tshirt_size: sizeSchema.nullable(), exchange: z.boolean().default(false) })
      .refine((x) => x.bib || x.tshirt_size, 'Choose what is being handed over').parse(await c.req.json())
    if (b.tshirt_size && !(await sql`select 1 from tshirt_inventory where size = ${b.tshirt_size}`).length)
      throw new ApiError(422, 'UNKNOWN_SIZE', 'This size is not in the stock list.')
    const event = {
      client_event_id: randomUUID(), participant_id: id, action: b.exchange ? 'EXCHANGE' : 'HANDOVER', bib_handed: b.bib,
      tshirt_size: b.tshirt_size, handed_over_at: new Date().toISOString(),
    }
    const [row] = await withRetry(() => sql`select record_kit_handovers(${sql.json([event])}, null) as r`)
    const outcome = row!.r[0].outcome as string
    if (outcome === 'NOT_ELIGIBLE') throw new ApiError(409, 'NOT_PAID', 'This registration is not paid, so no kit can be given.')
    if (outcome === 'CONFLICT') throw new ApiError(409, 'ALREADY_COLLECTED', 'This was already collected. Refresh to see when.')
    const [p] = await sql`select registration_no from participants where id = ${id}`
    await audit(sql, c.get('actor'), 'CHECK_IN', p!.registration_no, { bib: b.bib, tshirt: b.tshirt_size, exchange: b.exchange })
    return c.json({ ok: true })
  })
  return app
}

/** Admin only: corrections and downloads. */
export function registrationAdminRoutes(deps: Deps) {
  const { sql, vault, config } = deps
  const { status, tables, where } = queryParts(deps)
  const app = new Hono<OrgVars>()

  app.get('/export/:file{registrations\\.(?:xlsx|csv)}', async (c) => {
    const format = c.req.param('file').split('.')[1], filters = c.req.query()
    const rows = await sql`
      select p.registration_no, p.full_name, p.aadhaar, p.dob, p.gender, c.code, p.tshirt_size, p.blood_group, p.phone, ${status} as payment
      from ${tables} where ${where(filters)} order by p.registration_no`
    // Written first: no file leaves without a record of it.
    await audit(sql, c.get('actor'), 'DOWNLOAD_REGISTRATIONS', null, {
      rows: rows.length, format, filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
    })
    const table = [
      ['Registration ID', 'Name', 'Aadhaar Number', 'DOB', 'Gender', 'Category', 'T-shirt Size', 'Blood Group', 'Mobile', 'Payment Status'],
      ...rows.map((r) => [r.registration_no, r.full_name, vault.decrypt(r.aadhaar), r.dob, GENDER[r.gender], r.code, r.tshirt_size,
        r.blood_group === 'UNKNOWN' ? 'Don’t know' : r.blood_group ?? '', r.phone ?? '', STATUSES[r.payment as keyof typeof STATUSES]]),
    ]
    return format === 'csv' ? sendFile(c, 'registrations.csv', 'text/csv; charset=utf-8', toCsv(table))
      : sendFile(c, 'registrations.xlsx', XLSX_TYPE, xlsxFile('Registrations', table, [15, 28, 16, 12, 9, 10, 12, 12, 13, 15]))
  })

  app.patch('/registrations/:id', async (c) => {
    const id = uuid(c.req.param('id'))
    const patch = z.object({
      full_name: z.string().max(200).transform(cleanName), dob: z.string(), gender: z.enum(['M', 'F', 'O']), category_code: z.string(),
      tshirt_size: z.string(), aadhaar: z.string().max(20), blood_group: z.string(), phone: z.string(),
      emergency_name: z.string().max(100).transform(cleanName), emergency_phone: z.string(),
    }).partial().parse(await c.req.json())
    const [p] = await sql`
      select p.full_name, p.dob, p.gender, c.code as category_code, p.tshirt_size, p.phone, coalesce(p.blood_group, '') as blood_group,
             coalesce(p.emergency_name, '') as emergency_name, coalesce(p.emergency_phone, '') as emergency_phone
      from participants p join race_categories c on c.id = p.category_id where p.id = ${id}`
    if (!p) throw new ApiError(404, 'NOT_FOUND', 'Registration not found.')

    // The same rules as the public form, but only for what is being changed: older rows may lack newer fields.
    const errors = validateRunner({ aadhaar: '', ...p, ...patch } as unknown as Runner, await config.get())
    if (patch.phone === '') errors.phone = 'Mobile must be a 10-digit Indian number'
    const bad = (Object.keys(errors) as RunnerField[]).filter((k) => k in patch)
    if (bad.length) throw new ApiError(422, 'INVALID_DETAILS', bad.map((k) => errors[k]).join('. ') + '.')

    const { aadhaar, ...rest } = patch
    const change = {
      ...rest, ...(aadhaar !== undefined && vault.seal(aadhaar)),
      ...(rest.phone !== undefined && { phone: cleanPhone(rest.phone) }),
      ...(rest.emergency_phone !== undefined && { emergency_phone: cleanPhone(rest.emergency_phone) }),
    }
    await withRetry(() => sql`select edit_participant(${id}, ${sql.json(change as never)}, ${c.get('actor')})`)
    return c.json({ ok: true })
  })
  return app
}
