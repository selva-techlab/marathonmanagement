import { createHash } from 'node:crypto'
import {
  BULK_MAX, checkBulkRunners, cleanName, cleanPhone, GROUP_MAX, GROUP_MIN, INSTITUTION_KINDS, QR_TOKEN, SIZES,
  type BulkReport, type PublicConfig, type Runner,
} from '@marathon/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import QRCode from 'qrcode'
import { z } from 'zod'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { buildTemplate, validateWorkbook } from '../services/excel'

const runnerSchema = z.object({
  full_name: z.string().max(200).transform(cleanName),
  dob: z.string(),
  gender: z.enum(['M', 'F', 'O']),
  category_code: z.string(),
  tshirt_size: z.enum(SIZES),
  aadhaar_last4: z.string().regex(/^(\d{4})?$/, 'send only the last 4 digits').default(''),
})

export const phoneSchema = z.string().transform((s, ctx) => {
  const phone = cleanPhone(s)
  if (phone) return phone
  ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' })
  return z.NEVER
})

const orderSchema = z.object({
  idempotency_key: z.uuid(),
  order_type: z.enum(['INDIVIDUAL', 'GROUP', 'INSTITUTION']),
  payment_method: z.enum(['RAZORPAY', 'NEFT']),
  payer: z.object({
    name: z.string().transform(cleanName).pipe(z.string().min(2).max(100)),
    phone: phoneSchema,
    email: z.union([z.literal(''), z.email()]).default(''),
  }),
  institution: z.object({
    name: z.string().trim().min(2).max(200),
    kind: z.enum(INSTITUTION_KINDS),
    gstin: z.string().trim().toUpperCase().regex(/^([0-9A-Z]{15})?$/, 'GSTIN has 15 characters').default(''),
    address: z.string().trim().max(500).default(''),
  }).nullish(),
  participants: z.array(runnerSchema).min(1).max(BULK_MAX),
}).superRefine((o, ctx) => {
  const n = o.participants.length
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (o.order_type === 'INDIVIDUAL' && n !== 1) issue('participants', 'Individual registration is for one runner')
  if (o.order_type === 'GROUP' && (n < GROUP_MIN || n > GROUP_MAX)) issue('participants', `A group has ${GROUP_MIN} to ${GROUP_MAX} runners`)
  if (o.order_type === 'INSTITUTION' && !o.institution) issue('institution', 'Enter the institution details')
  if (o.payment_method === 'NEFT' && o.order_type !== 'INSTITUTION') issue('payment_method', 'Bank transfer is for institutions only')
})

interface OrderSummary {
  id: string
  order_code: string
  status: string
  total_amount_paise: number
  razorpay_order_id: string | null
  replay: boolean
}

export function publicRoutes({ sql, razorpay, notifier }: Deps) {
  const app = new Hono()

  // Every visitor needs this, so a burst of visitors shares one query every 10 seconds.
  let cached: { at: number; value: Promise<PublicConfig> } | null = null
  function getConfig(): Promise<PublicConfig> {
    if (cached && Date.now() - cached.at < 10_000) return cached.value
    const entry = { at: Date.now(), value: loadConfig() }
    cached = entry
    entry.value.catch(() => { if (cached === entry) cached = null })
    return entry.value
  }
  async function loadConfig(): Promise<PublicConfig> {
    const [[event], categories, stock] = await Promise.all([
      sql`select event_name, event_date, venue, expo_info, registration_open from event_settings where id = 1`,
      sql`select code, title, min_age, max_age, fee_paise,
            not exists (select 1 from bib_inventory b where b.category_id = c.id and b.status = 'AVAILABLE') as sold_out
          from race_categories c where active order by sort_order`,
      sql`select size, greatest(available, 0) as available from tshirt_reconciliation`,
    ])
    if (!event) throw new Error('event_settings is empty: run supabase/seed.sql')
    return { ...event, categories, stock: Object.fromEntries(stock.map((s) => [s.size, s.available])) } as unknown as PublicConfig
  }

  app.get('/public/config', async (c) => {
    c.header('cache-control', 'public, max-age=10, stale-while-revalidate=60')
    return c.json(await getConfig())
  })

  // ---------------------------------------------------------- bulk upload ---
  const template = new Uint8Array(buildTemplate())
  app.get('/public/bulk/template.xlsx', (c) => {
    c.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    c.header('content-disposition', 'attachment; filename="marathon-bulk-template.xlsx"')
    c.header('cache-control', 'public, max-age=3600')
    return c.body(template)
  })

  async function markAlreadyRegistered(report: BulkReport, config: PublicConfig): Promise<BulkReport> {
    const good = report.rows.filter((r) => !r.errors.length)
    if (!good.length) return report
    const taken = await sql`select distinct idx from find_registered_runners(${sql.json(good.map((r) => r.runner) as never)})`
    if (!taken.length) return report
    for (const { idx } of taken) good[idx]!.errors.push('Already registered')
    const { valid, shortages, total_paise } = checkBulkRunners(good.filter((r) => !r.errors.length).map((r) => r.runner), config)
    return { ...report, valid, invalid: report.rows.length - valid, shortages, total_paise }
  }

  /** Dry run. Takes the .xlsx itself (multipart "file"), or rows the browser already parsed and masked. */
  app.post('/public/bulk/validate', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async (c) => {
    const config = await getConfig()
    if (c.req.header('content-type')?.startsWith('multipart/form-data')) {
      const file = (await c.req.parseBody())['file']
      if (!(file instanceof File)) throw new ApiError(422, 'FILE_MISSING', 'Choose the filled template.')
      return c.json(await markAlreadyRegistered(validateWorkbook(await file.arrayBuffer(), config), config))
    }
    const { runners } = z.object({ runners: z.array(runnerSchema).min(1).max(BULK_MAX) }).parse(await c.req.json())
    return c.json(await markAlreadyRegistered(checkBulkRunners(runners, config), config))
  })

  // --------------------------------------------------------------- orders ---
  app.post('/orders', bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    const { idempotency_key, ...order } = orderSchema.parse(await c.req.json())
    const report = checkBulkRunners(order.participants as Runner[], await getConfig())
    if (report.invalid) {
      throw new ApiError(422, 'INVALID_RUNNERS', 'Some runner details need to be corrected.',
        report.rows.flatMap((r, index) => (r.errors.length ? [{ index, errors: r.errors }] : [])))
    }

    const payload = { ...order, idempotency_key, payload_hash: createHash('sha256').update(JSON.stringify(order)).digest('hex') }
    const [row] = await withRetry(() => sql`select create_registration_order(${sql.json(payload as never)}) as o`)
    const created = row!.o as OrderSummary
    let gatewayOrder = created.razorpay_order_id

    if (created.status === 'PENDING_PAYMENT' && !gatewayOrder) {
      let fresh: { id: string }
      try {
        fresh = await razorpay.createOrder({ amount: created.total_amount_paise, receipt: created.order_code, orderId: created.id })
      } catch (e) {
        console.error('[razorpay] order creation failed:', (e as Error).message)
        // The order is saved; the same idempotency key picks it up again.
        throw new ApiError(502, 'GATEWAY_UNAVAILABLE', 'The payment service did not respond. Your details are saved. Try again.')
      }
      // Two simultaneous requests may both get here. The first write wins and both use it.
      await sql`update registration_orders set razorpay_order_id = ${fresh.id} where id = ${created.id} and razorpay_order_id is null`
      const [saved] = await sql`select razorpay_order_id from registration_orders where id = ${created.id}`
      gatewayOrder = saved!.razorpay_order_id
    }
    return c.json({
      id: created.id,
      order_code: created.order_code,
      status: created.status,
      total_amount_paise: created.total_amount_paise,
      razorpay: created.status === 'PENDING_PAYMENT' ? { key_id: razorpay.keyId, order_id: gatewayOrder } : null,
    }, created.replay ? 200 : 201)
  })

  const orderId = (s: string) => {
    if (!z.uuid().safeParse(s).success) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found.')
    return s
  }

  /** Anyone holding the (random) order id can open this, so it lists no runner details. */
  app.get('/orders/:id', async (c) => {
    const [o] = await sql`
      select o.id, o.order_code, o.order_type, o.status, o.payment_method, o.participant_count, o.total_amount_paise,
             o.payer_name, o.created_at, o.review_note, i.name as institution_name, i.gstin, i.address, e.event_name, e.event_date,
             case when o.status = 'CONFIRMED' then o.master_qr_token end as pass_token,
             case when o.status = 'AWAITING_BANK_APPROVAL' then e.bank_details end as bank_details
      from registration_orders o cross join event_settings e left join institutions i on i.id = o.institution_id
      where o.id = ${orderId(c.req.param('id'))}`
    if (!o) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found.')
    const lines = await sql`
      select c.code, c.title, c.fee_paise, count(*) as runners
      from participants p join race_categories c on c.id = p.category_id
      where p.order_id = ${o.id} group by c.id order by c.sort_order`
    c.header('cache-control', 'no-store')
    return c.json({ ...o, lines })
  })

  /**
   * Called by the browser right after checkout, so the pass appears even when the
   * webhook is slow. The signature only proves the payment was authorised, so the
   * captured state and amount are read from Razorpay itself.
   */
  app.post('/orders/:id/verify', async (c) => {
    const id = orderId(c.req.param('id'))
    const body = z.object({
      razorpay_order_id: z.string(), razorpay_payment_id: z.string(), razorpay_signature: z.string(),
    }).parse(await c.req.json())
    const [o] = await sql`select razorpay_order_id from registration_orders where id = ${id}`
    if (!o || o.razorpay_order_id !== body.razorpay_order_id
        || !razorpay.isValidCallback(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature))
      throw new ApiError(400, 'BAD_SIGNATURE', 'This payment could not be verified.')
    const p = await razorpay.getPayment(body.razorpay_payment_id)
    if (p.status === 'captured' && p.order_id === body.razorpay_order_id && p.currency === 'INR') {
      await withRetry(() => sql`select confirm_razorpay_payment(${body.razorpay_order_id}, ${p.id}, ${p.amount})`)
      void notifier.kick()
    }
    const [now] = await sql`select status from registration_orders where id = ${id}`
    return c.json({ status: now!.status })
  })

  // ---------------------------------------------------------------- passes ---
  app.get('/public/pass/:token', async (c) => {
    const token = c.req.param('token')
    const rows = QR_TOKEN.test(token) ? await sql`
      select p.full_name, p.bib_number, p.tshirt_size, p.tshirt_status, p.qr_token, p.bib_collected_at is not null as collected,
             c.code as category_code, o.order_code, o.payer_name
      from participants p join registration_orders o on o.id = p.order_id join race_categories c on c.id = p.category_id
      where p.state = 'CONFIRMED' and (o.master_qr_token = ${token} or p.qr_token = ${token}) order by p.position` : []
    if (!rows.length) throw new ApiError(404, 'PASS_NOT_FOUND', 'This pass was not found.')
    const [event] = await sql`select event_name, event_date, venue, expo_info from event_settings`
    const { order_code, payer_name } = rows[0]!
    c.header('cache-control', 'no-store')
    return c.json({
      event, order_code, payer_name,
      master_token: token.startsWith('M') ? token : null,
      runners: rows.map(({ order_code: _o, payer_name: _p, ...runner }) => runner),
    })
  })

  /** Draws a token as a QR image (the WhatsApp header picture). Says nothing about whether the token exists. */
  app.get('/qr/:file{[MR][0-9a-f]{32}\\.png}', async (c) => {
    const png = await QRCode.toBuffer(c.req.param('file').slice(0, -4), { width: 480, margin: 3, errorCorrectionLevel: 'M' })
    c.header('content-type', 'image/png')
    c.header('cache-control', 'public, max-age=31536000, immutable')
    return c.body(new Uint8Array(png))
  })

  return app
}
