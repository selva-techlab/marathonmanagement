import { randomUUID } from 'node:crypto'
import { EXPENSE_CATEGORIES, PAYMENT_MODES } from '@marathon/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import type { OrgVars } from '../auth'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { audit, sendFile, sizeSchema, uuid, xlsxFile, XLSX_TYPE } from '../http'

const count = z.number().int().min(0).max(100_000)

const RECEIPT_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const
type ReceiptType = keyof typeof RECEIPT_TYPES
const receiptPath = z.string().regex(/^\d{4}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/)

const ledgerSchema = z.object({
  entry_type: z.enum(['EXPENSE', 'INCOME']),
  title: z.string().trim().min(1).max(200),
  category: z.enum(['SPONSOR', ...Object.keys(EXPENSE_CATEGORIES)]),
  vendor_name: z.string().trim().max(200).default(''),
  paid_by: z.string().trim().max(100).default(''),
  amount: z.number().positive().max(99_999_999),
  payment_mode: z.enum(['UPI', 'CASH', 'BANK_TRANSFER']),
  payment_status: z.enum(['PENDING', 'PAID']),
  receipt_image_url: receiptPath.nullish().transform((v) => v ?? null),
  entry_date: z.iso.date(),
}).refine((e) => (e.entry_type === 'INCOME') === (e.category === 'SPONSOR'), { path: ['category'], message: 'Income entries are for sponsors' })

/** Admin only: orders and invoices, T-shirt stock, expenses, scanner volunteers. */
export function adminRoutes(deps: Deps) {
  const { sql, supabase, razorpay, notifier } = deps
  const app = new Hono<OrgVars>()

  // ------------------------------------------------------- orders and NEFT ---
  app.get('/orders', async (c) => {
    const view = z.enum(['neft', 'flagged', 'recent']).catch('recent').parse(c.req.query('view'))
    const q = (c.req.query('q') ?? '').trim()
    const filter = {
      neft: sql`o.status = 'AWAITING_BANK_APPROVAL'`,
      flagged: sql`(o.attention_reason is not null or n.status = 'FAILED')`,
      recent: sql`true`,
    }[view]
    const search = q ? sql`and (o.order_code ilike ${q + '%'} or o.payer_phone like ${q + '%'} or o.payer_name ilike ${'%' + q + '%'})` : sql``
    const orders = await sql`
      select o.id, o.order_code, o.order_type, o.status, o.payment_method, o.payer_name, o.payer_phone, o.payer_email,
             o.participant_count, o.total_amount_paise, o.attention_reason, o.review_note, o.created_at, o.confirmed_at,
             i.name as institution_name, i.gstin, n.status as whatsapp_status, n.last_error as whatsapp_error,
             (select string_agg(coalesce(pay.razorpay_payment_id, pay.bank_reference), ', ')
                from payments pay where pay.order_id = o.id) as payment_refs
      from registration_orders o
      left join institutions i on i.id = o.institution_id
      left join notifications n on n.order_id = o.id
      where ${filter} ${search}
      order by o.created_at desc limit 100`
    return c.json({ orders })
  })

  app.post('/orders/:id/approve-neft', async (c) => {
    const b = z.object({
      utr: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,30}$/, 'Enter the UTR from the bank statement'),
      amount_paise: z.number().int().positive(),
    }).parse(await c.req.json())
    const [row] = await withRetry(() => sql`
      select approve_neft_order(${uuid(c.req.param('id'))}, ${b.utr}, ${b.amount_paise}, ${c.get('actor')}) as o`)
    await audit(sql, c.get('actor'), 'APPROVE_TRANSFER', row!.o.order_code, { utr: b.utr, amount_paise: b.amount_paise })
    void notifier.kick()
    return c.json(row!.o)
  })

  app.post('/orders/:id/reject-neft', async (c) => {
    const { note } = z.object({ note: z.string().trim().min(3, 'Give a reason').max(500) }).parse(await c.req.json())
    const [row] = await sql`select reject_neft_order(${uuid(c.req.param('id'))}, ${note}, ${c.get('actor')}) as o`
    await audit(sql, c.get('actor'), 'REJECT_TRANSFER', row!.o.order_code, { note })
    return c.json(row!.o)
  })

  /** For a payer who says "money was debited": asks Razorpay and settles anything captured. */
  app.post('/orders/:id/recheck-payment', async (c) => {
    const [o] = await sql`select razorpay_order_id from registration_orders where id = ${uuid(c.req.param('id'))}`
    if (!o?.razorpay_order_id) throw new ApiError(409, 'NO_ONLINE_PAYMENT', 'This order has no Razorpay payment.')
    const { items } = await razorpay.getOrderPayments(o.razorpay_order_id)
    const captured = items.filter((p) => p.status === 'captured' && p.currency === 'INR')
    for (const p of captured) await withRetry(() => sql`select confirm_razorpay_payment(${o.razorpay_order_id}, ${p.id}, ${p.amount})`)
    void notifier.kick()
    return c.json({ captured: captured.length })
  })

  app.post('/orders/:id/retry-bibs', async (c) => {
    const [row] = await withRetry(() => sql`select retry_bibs(${uuid(c.req.param('id'))}) as missing`)
    return c.json({ missing: row!.missing })
  })

  app.post('/orders/:id/clear-flag', async (c) => {
    await sql`update registration_orders set attention_reason = null where id = ${uuid(c.req.param('id'))}`
    return c.json({ ok: true })
  })

  app.post('/orders/:id/resend-whatsapp', async (c) => {
    const [n] = await sql`
      update notifications set status = 'QUEUED', attempts = 0, next_attempt_at = now()
      where order_id = ${uuid(c.req.param('id'))} returning id`
    if (!n) throw new ApiError(409, 'NOT_CONFIRMED', 'Only confirmed orders have a pass to send.')
    void notifier.kick()
    return c.json({ ok: true })
  })

  // ------------------------------------------------------------- T-shirts ---
  app.get('/stock', async (c) => {
    const [sizes, swaps, conflicts, [settings]] = await Promise.all([
      sql`select * from tshirt_reconciliation where active or reserved_count + distributed_count > 0 order by sort_order, size`,
      sql`select p.id, p.full_name, p.bib_number, p.tshirt_size, o.order_code, o.payer_phone
          from participants p join registration_orders o on o.id = p.order_id
          where p.tshirt_status = 'SIZE_SWAP_REQUIRED' order by o.confirmed_at limit 200`,
      sql`select l.id, l.handed_over_at, l.requested_size, p.full_name, p.bib_number, p.distributed_size as recorded_size,
                 v.full_name as volunteer
          from kit_handover_logs l join participants p on p.id = l.participant_id
          left join volunteers v on v.id = l.volunteer_id
          where l.is_conflict order by l.synced_at desc limit 50`,
      sql`select low_stock_threshold from event_settings`,
    ])
    return c.json({ sizes, swaps, conflicts, threshold: settings!.low_stock_threshold })
  })

  app.put('/stock-threshold', async (c) => {
    const { threshold } = z.object({ threshold: count }).parse(await c.req.json())
    await sql`update event_settings set low_stock_threshold = ${threshold}`
    await audit(sql, c.get('actor'), 'CHANGE_SETTINGS', 'low stock threshold', { threshold })
    return c.json({ ok: true })
  })

  app.put('/stock/:size', async (c) => {
    const b = z.object({ total_ordered: count, damaged_or_buffer: count }).parse(await c.req.json())
    const size = sizeSchema.parse(c.req.param('size'))
    const [row] = await withRetry(() => sql`
      select set_tshirt_stock(${size}, ${b.total_ordered}, ${b.damaged_or_buffer}) as newly_reserved`)
    await audit(sql, c.get('actor'), 'CHANGE_STOCK', size, b)
    return c.json({ newly_reserved: row!.newly_reserved })
  })

  app.post('/participants/:id/size', async (c) => {
    const b = z.object({ size: sizeSchema }).parse(await c.req.json())
    await withRetry(() => sql`select resolve_size_swap(${uuid(c.req.param('id'))}, ${b.size})`)
    return c.json({ ok: true })
  })

  // --------------------------------------------------------------- ledger ---
  const entries = (query: Record<string, string | undefined>) => {
    const day = z.union([z.literal(''), z.iso.date()]).default('')
    const f = z.object({ category: z.string().default(''), from: day, to: day, q: z.string().trim().max(100).default('') }).parse(query)
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    return sql`select * from expenses where true
      ${f.category ? sql`and category = ${f.category}` : sql``} ${f.from ? sql`and entry_date >= ${f.from}` : sql``} ${f.to ? sql`and entry_date <= ${f.to}` : sql``}
      ${f.q ? sql`and (title ilike ${like} or vendor_name ilike ${like} or paid_by ilike ${like})` : sql``}
      order by entry_date desc, created_at desc limit 5000`
  }
  app.get('/expenses', async (c) => {
    const [rows, [summary]] = await Promise.all([entries(c.req.query()), sql`select * from ledger_summary`])
    return c.json({ entries: rows, summary })
  })

  app.get('/export/expenses.xlsx', async (c) => {
    const rows = await entries(c.req.query())
    await audit(sql, c.get('actor'), 'DOWNLOAD_EXPENSES', null, { rows: rows.length })
    const total = rows.reduce((n, e) => n + (e.entry_type === 'EXPENSE' ? e.amount : 0), 0)
    return sendFile(c, 'expenses.xlsx', XLSX_TYPE, xlsxFile('Expenses', [
      ['Date', 'Type', 'Category', 'Description', 'Vendor or sponsor', 'Amount (₹)', 'Paid by', 'Payment mode', 'Status', 'Receipt', 'Entered by'],
      ...rows.map((e) => [e.entry_date, e.entry_type === 'INCOME' ? 'Income' : 'Expense', EXPENSE_CATEGORIES[e.category] ?? 'Sponsor', e.title, e.vendor_name,
        e.amount, e.paid_by, PAYMENT_MODES[e.payment_mode], e.payment_status === 'PAID' ? 'Paid' : 'Pending', e.receipt_image_url ? 'Yes' : 'No', e.created_by]),
      [], ['', '', '', 'Total expenses', '', total],
    ], [12, 10, 16, 32, 22, 13, 18, 14, 10, 9, 26]))
  })

  app.post('/expenses', async (c) => {
    const entry = ledgerSchema.parse(await c.req.json())
    const [row] = await sql`insert into expenses ${sql({ ...entry, created_by: c.get('actor') })} returning *`
    return c.json(row, 201)
  })

  app.patch('/expenses/:id', async (c) => {
    const { payment_status } = z.object({ payment_status: z.enum(['PENDING', 'PAID']) }).parse(await c.req.json())
    const [row] = await sql`update expenses set payment_status = ${payment_status} where id = ${uuid(c.req.param('id'))} returning *`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Entry not found.')
    return c.json(row)
  })

  app.delete('/expenses/:id', async (c) => {
    const [row] = await sql`delete from expenses where id = ${uuid(c.req.param('id'))} returning title, amount, receipt_image_url`
    if (row) await audit(sql, c.get('actor'), 'DELETE_EXPENSE', row.title, { amount: row.amount })
    if (row?.receipt_image_url) await supabase.storage.from('receipts').remove([row.receipt_image_url])
    return c.json({ ok: true })
  })

  /** The browser uploads straight to Supabase Storage with this one-time link. */
  app.post('/receipts', async (c) => {
    const { content_type } = z.object({
      content_type: z.enum(Object.keys(RECEIPT_TYPES) as [ReceiptType, ...ReceiptType[]], 'Use a photo (JPG, PNG, WebP) or a PDF'),
    }).parse(await c.req.json())
    const path = `${new Date().getFullYear()}/${randomUUID()}.${RECEIPT_TYPES[content_type]}`
    const { data, error } = await supabase.storage.from('receipts').createSignedUploadUrl(path)
    if (error) throw new Error(`Storage: ${error.message}`)
    return c.json({ path, upload_url: data.signedUrl })
  })

  app.get('/expenses/:id/receipt', async (c) => {
    const [row] = await sql`select receipt_image_url from expenses where id = ${uuid(c.req.param('id'))}`
    if (!row?.receipt_image_url) throw new ApiError(404, 'NO_RECEIPT', 'This entry has no receipt.')
    const { data, error } = await supabase.storage.from('receipts').createSignedUrl(row.receipt_image_url, 300)
    if (error) throw new Error(`Storage: ${error.message}`)
    return c.json({ url: data.signedUrl })
  })

  // ----------------------------------------------------------- volunteers ---
  app.get('/volunteers', async (c) => {
    const volunteers = await sql`
      select v.id, v.full_name, v.phone, v.role, v.status, v.created_at,
             (select count(*) from kit_handover_logs l where l.volunteer_id = v.id and not l.is_conflict) as handovers
      from volunteers v order by (v.status = 'PENDING') desc, v.created_at desc`
    return c.json({ volunteers })
  })

  app.patch('/volunteers/:id', async (c) => {
    const { status } = z.object({ status: z.enum(['APPROVED', 'REJECTED']) }).parse(await c.req.json())
    const [row] = await sql`
      update volunteers set status = ${status}, reviewed_by = ${c.get('actor')}, reviewed_at = now()
      where id = ${uuid(c.req.param('id'))} returning id, status`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Volunteer not found.')
    return c.json(row)
  })

  return app
}
