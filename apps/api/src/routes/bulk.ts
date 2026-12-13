import { AADHAAR_TAKEN, BULK_MAX, checkBulkRunners, cleanName, INSTITUTION_KINDS, type BulkReport, type PublicConfig } from '@marathon/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { OrgVars } from '../auth'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { audit, phoneSchema, sendFile, uuid, XLSX_TYPE } from '../http'
import { buildTemplate, validateWorkbook } from '../services/excel'
import { runnerSchema } from './public'

const institutionSchema = z.object({
  name: z.string().trim().min(2, 'Enter the name').max(200),
  kind: z.enum(INSTITUTION_KINDS),
  contact_person: z.string().transform(cleanName).pipe(z.string().min(2, 'Enter the contact person').max(100)),
  contact_phone: phoneSchema,
  contact_email: z.union([z.literal(''), z.email('Check the email address')]).default(''),
  address: z.string().trim().max(500).default(''),
  gstin: z.string().trim().toUpperCase().regex(/^([0-9A-Z]{15})?$/, 'GSTIN has 15 characters').default(''),
})

/** Admin only: schools, colleges, companies and clubs, and their participant lists. */
export function bulkRoutes({ sql, vault, config, notifier }: Deps) {
  const app = new Hono<OrgVars>()

  app.get('/institutions', async (c) => c.json({ institutions: await sql`
    select i.*, count(p.id) filter (where p.state = 'CONFIRMED') as confirmed, count(p.id) filter (where p.state = 'HELD') as waiting
    from institutions i left join participants p on p.institution_id = i.id group by i.id order by i.created_at desc` }))

  app.post('/institutions', async (c) => {
    const [row] = await sql`insert into institutions ${sql(institutionSchema.parse(await c.req.json()))} returning id, name`
    await audit(sql, c.get('actor'), 'ADD_INSTITUTION', row!.name)
    return c.json(row, 201)
  })
  app.put('/institutions/:id', async (c) => {
    const [row] = await sql`update institutions set ${sql(institutionSchema.parse(await c.req.json()))} where id = ${uuid(c.req.param('id'))} returning id, name`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Institution not found.')
    await audit(sql, c.get('actor'), 'EDIT_INSTITUTION', row.name)
    return c.json(row)
  })

  app.get('/bulk/template.xlsx', async (c) => sendFile(c, 'bulk-registration-template.xlsx', XLSX_TYPE, buildTemplate(await config.get())))

  async function markTaken(report: BulkReport, rules: PublicConfig): Promise<BulkReport> {
    const good = report.rows.filter((r) => !r.errors.length)
    const hashes = good.map((r) => vault.seal(r.runner.aadhaar).aadhaar_hash)
    const taken = new Set((await sql`select registered_aadhaar(${hashes}::text[]) as hash`).map((r) => r.hash))
    good.forEach((r, i) => { if (taken.has(hashes[i])) r.errors.push(AADHAAR_TAKEN) })
    const { valid, shortages, total_paise } = checkBulkRunners(good.filter((r) => !r.errors.length).map((r) => r.runner), rules)
    return { ...report, valid, invalid: report.rows.length - valid, shortages, total_paise }
  }

  /** Checks an .xlsx or .csv and saves nothing. */
  app.post('/bulk/validate', bodyLimit({ maxSize: 3 * 1024 * 1024 }), async (c) => {
    const file = (await c.req.parseBody())['file']
    if (!(file instanceof File)) throw new ApiError(422, 'FILE_MISSING', 'Choose the filled template.')
    const rules = await config.get()
    const report = validateWorkbook(await file.arrayBuffer(), rules)
    return c.json(report.fatal ? report : await markTaken(report, rules))
  })

  app.post('/bulk/import', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    const b = z.object({
      idempotency_key: z.uuid(), institution_id: z.uuid(),
      payment_mode: z.enum(['OFFLINE', 'INVOICE', 'FREE']),
      reference: z.string().trim().max(60).default(''), // receipt or transfer number for OFFLINE
      runners: z.array(runnerSchema).min(1).max(BULK_MAX),
    }).parse(await c.req.json())
    const [inst] = await sql`select * from institutions where id = ${b.institution_id}`
    if (!inst) throw new ApiError(404, 'NOT_FOUND', 'Institution not found.')
    // Never trust the preview: everything is checked again, and the database checks uniqueness once more.
    const report = checkBulkRunners(b.runners, await config.get())
    if (report.invalid) throw new ApiError(422, 'INVALID_RUNNERS', 'Some rows are no longer valid. Choose the file again.')

    const { idempotency_key, ...rest } = b
    const payload = {
      idempotency_key, payload_hash: vault.hash(JSON.stringify(rest)), order_type: 'INSTITUTION', institution_id: inst.id,
      payment_method: b.payment_mode === 'INVOICE' ? 'NEFT' : b.payment_mode,
      payer: { name: inst.contact_person, phone: inst.contact_phone, email: inst.contact_email ?? '' },
      participants: b.runners.map(vault.sealRunner),
    }
    const [row] = await withRetry(() => sql`
      select import_bulk_order(${sql.json(payload as never)}, ${b.payment_mode === 'OFFLINE' ? b.reference : ''}, ${c.get('actor')}) as o`)
    const o = row!.o
    if (!o.replay) await audit(sql, c.get('actor'), 'BULK_IMPORT', o.order_code, { institution: inst.name, rows: b.runners.length, payment: b.payment_mode })
    void notifier.kick()
    return c.json({ id: o.id, order_code: o.order_code, status: o.status, imported: b.runners.length, total_amount_paise: o.total_amount_paise }, o.replay ? 200 : 201)
  })
  return app
}
