import { randomUUID } from 'node:crypto'
import { SIZES } from '@marathon/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import { requireAdmin, type AdminVars } from '../auth'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'

const uuid = (v: string) => {
  if (!z.uuid().safeParse(v).success) throw new ApiError(404, 'NOT_FOUND', 'Not found.')
  return v
}
const size = z.enum(SIZES)
const count = z.number().int().min(0).max(100_000)

const RECEIPT_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const
type ReceiptType = keyof typeof RECEIPT_TYPES
const receiptPath = z.string().regex(/^\d{4}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/)

const ledgerSchema = z.object({
  entry_type: z.enum(['EXPENSE', 'INCOME']),
  title: z.string().trim().min(1).max(200),
  category: z.enum(['PRINTING', 'MEDALS', 'HYDRATION', 'TIMING_VENDOR', 'PERMITS', 'VENUE', 'TSHIRTS', 'OTHER', 'SPONSOR']),
  vendor_name: z.string().trim().max(200).default(''),
  amount: z.number().positive().max(99_999_999),
  payment_mode: z.enum(['UPI', 'CASH', 'BANK_TRANSFER']),
  payment_status: z.enum(['PENDING', 'PAID']),
  receipt_image_url: receiptPath.nullish().transform((v) => v ?? null),
  entry_date: z.iso.date(),
}).refine((e) => (e.entry_type === 'INCOME') === (e.category === 'SPONSOR'), { path: ['category'], message: 'Income entries are for sponsors' })

/** Quotes a CSV cell, and stops Excel from running a name like "=HYPERLINK(...)" as a formula. */
const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

export function adminRoutes(deps: Deps) {
  const { sql, supabase, razorpay, notifier } = deps
  const app = new Hono<AdminVars>()
  app.use(requireAdmin(deps))

  app.get('/summary', async (c) => {
    const [[ledger], categories, [counts]] = await Promise.all([
      sql`select * from ledger_summary`,
      sql`select c.code, c.title, count(b.bib_number) as bibs, count(*) filter (where b.status = 'ASSIGNED') as assigned
          from race_categories c left join bib_inventory b on b.category_id = c.id group by c.id order by c.sort_order`,
      sql`select
          (select count(*) from registration_orders where status = 'AWAITING_BANK_APPROVAL') as neft_waiting,
          (select count(*) from volunteers where status = 'PENDING') as volunteers_waiting,
          (select count(*) from registration_orders where attention_reason is not null) as orders_flagged,
          (select count(*) from participants where tshirt_status = 'SIZE_SWAP_REQUIRED') as size_swaps,
          (select count(*) from notifications where status = 'FAILED') as whatsapp_failed,
          (select count(*) from participants where state = 'CONFIRMED') as runners,
          (select count(*) from participants where bib_collected_at is not null) as kits_collected`,
    ])
    return c.json({ ledger, categories, counts })
  })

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
      select approve_neft_order(${uuid(c.req.param('id'))}, ${b.utr}, ${b.amount_paise}, ${c.get('admin')}) as o`)
    void notifier.kick()
    return c.json(row!.o)
  })

  app.post('/orders/:id/reject-neft', async (c) => {
    const { note } = z.object({ note: z.string().trim().min(3, 'Give a reason').max(500) }).parse(await c.req.json())
    const [row] = await sql`select reject_neft_order(${uuid(c.req.param('id'))}, ${note}, ${c.get('admin')}) as o`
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

  /** Start list for the timing vendor and bib printing. */
  app.get('/participants.csv', async (c) => {
    const rows = await sql`
      select p.bib_number, p.full_name, p.gender, p.dob, c.code, p.tshirt_size, p.tshirt_status, p.distributed_size,
             o.order_code, i.name as institution, p.phone, p.bib_collected_at is not null as kit_collected
      from participants p join registration_orders o on o.id = p.order_id join race_categories c on c.id = p.category_id
      left join institutions i on i.id = o.institution_id
      where p.state = 'CONFIRMED' order by p.bib_number nulls last`
    const head = ['Bib', 'Name', 'Gender', 'DOB', 'Category', 'T-shirt', 'T-shirt status', 'Size given', 'Order', 'Institution', 'Phone', 'Kit collected']
    const lines = [head, ...rows.map((r) => Object.values(r))].map((r) => r.map(csvCell).join(','))
    c.header('content-type', 'text/csv; charset=utf-8')
    c.header('content-disposition', 'attachment; filename="participants.csv"')
    return c.body('﻿' + lines.join('\r\n')) // BOM, so Excel shows Tamil names correctly
  })

  // ------------------------------------------------------------- T-shirts ---
  app.get('/stock', async (c) => {
    const [sizes, swaps, conflicts] = await Promise.all([
      sql`select * from tshirt_reconciliation order by size`,
      sql`select p.id, p.full_name, p.bib_number, p.tshirt_size, o.order_code, o.payer_phone
          from participants p join registration_orders o on o.id = p.order_id
          where p.tshirt_status = 'SIZE_SWAP_REQUIRED' order by o.confirmed_at limit 200`,
      sql`select l.id, l.handed_over_at, l.requested_size, p.full_name, p.bib_number, p.distributed_size as recorded_size,
                 v.full_name as volunteer
          from kit_handover_logs l join participants p on p.id = l.participant_id
          left join volunteers v on v.id = l.volunteer_id
          where l.is_conflict order by l.synced_at desc limit 50`,
    ])
    return c.json({ sizes, swaps, conflicts })
  })

  app.put('/stock/:size', async (c) => {
    const b = z.object({ total_ordered: count, damaged_or_buffer: count }).parse(await c.req.json())
    const [row] = await withRetry(() => sql`
      select set_tshirt_stock(${size.parse(c.req.param('size'))}, ${b.total_ordered}, ${b.damaged_or_buffer}) as newly_reserved`)
    return c.json({ newly_reserved: row!.newly_reserved })
  })

  app.post('/participants/:id/size', async (c) => {
    const b = z.object({ size }).parse(await c.req.json())
    await withRetry(() => sql`select resolve_size_swap(${uuid(c.req.param('id'))}, ${b.size})`)
    return c.json({ ok: true })
  })

  // --------------------------------------------------------------- ledger ---
  app.get('/expenses', async (c) => {
    const [entries, [summary]] = await Promise.all([
      sql`select * from expenses order by entry_date desc, created_at desc limit 1000`,
      sql`select * from ledger_summary`,
    ])
    return c.json({ entries, summary })
  })

  app.post('/expenses', async (c) => {
    const entry = ledgerSchema.parse(await c.req.json())
    const [row] = await sql`insert into expenses ${sql({ ...entry, created_by: c.get('admin') })} returning *`
    return c.json(row, 201)
  })

  app.patch('/expenses/:id', async (c) => {
    const { payment_status } = z.object({ payment_status: z.enum(['PENDING', 'PAID']) }).parse(await c.req.json())
    const [row] = await sql`update expenses set payment_status = ${payment_status} where id = ${uuid(c.req.param('id'))} returning *`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Entry not found.')
    return c.json(row)
  })

  app.delete('/expenses/:id', async (c) => {
    const [row] = await sql`delete from expenses where id = ${uuid(c.req.param('id'))} returning receipt_image_url`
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
      update volunteers set status = ${status}, reviewed_by = ${c.get('admin')}, reviewed_at = now()
      where id = ${uuid(c.req.param('id'))} returning id, status`
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Volunteer not found.')
    return c.json(row)
  })

  return app
}
