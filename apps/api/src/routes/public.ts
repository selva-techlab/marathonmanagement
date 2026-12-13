import { aadhaarProblem, checkBulkRunners, cleanName, GROUP_MAX, QR_TOKEN } from '@marathon/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import QRCode from 'qrcode'
import { z } from 'zod'
import type { Deps } from '../context'
import { withRetry } from '../db'
import { ApiError } from '../errors'
import { phoneSchema } from '../http'
import { perIp } from '../ratelimit'

const MAP_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' }

export const runnerSchema = z.object({
  full_name: z.string().max(200).transform(cleanName),
  dob: z.string(),
  gender: z.enum(['M', 'F', 'O']),
  category_code: z.string(),
  tshirt_size: z.string(),
  aadhaar: z.string().max(20),
  blood_group: z.string().default(''),
  emergency_name: z.string().max(100).transform(cleanName),
  emergency_phone: z.string().max(20),
  phone: z.string().max(20).optional(),
})

const orderSchema = z.object({
  idempotency_key: z.uuid(),
  payer: z.object({
    name: z.string().transform(cleanName).pipe(z.string().min(2).max(100)),
    phone: phoneSchema,
    email: z.union([z.literal(''), z.email()]).default(''),
  }),
  consent: z.literal(true, 'Tick the consent box to continue'),
  participants: z.array(runnerSchema.omit({ phone: true })).min(1).max(GROUP_MAX),
})

interface OrderSummary {
  id: string
  order_code: string
  status: string
  total_amount_paise: number
  razorpay_order_id: string | null
  replay: boolean
}

export function publicRoutes(deps: Deps) {
  const { sql, razorpay, notifier, vault, config, supabase } = deps
  const app = new Hono()

  app.get('/public/config', async (c) => {
    c.header('cache-control', 'public, max-age=10, stale-while-revalidate=60')
    return c.json(await config.get())
  })

  // --------------------------------------------------------------- orders ---
  /** Lets the form warn before payment. Says yes or no, nothing about who it is. */
  app.post('/public/aadhaar-check', perIp(deps, 'aadhaar', 60, 10), bodyLimit({ maxSize: 1024 }), async (c) => {
    const { aadhaar } = z.object({ aadhaar: z.string().refine((v) => !aadhaarProblem(v), 'Not a valid Aadhaar number') }).parse(await c.req.json())
    const taken = await sql`select registered_aadhaar(array[${vault.seal(aadhaar).aadhaar_hash}])`
    return c.json({ registered: taken.length > 0 })
  })

  app.post('/orders', perIp(deps, 'orders', 40, 10), bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const { idempotency_key, consent: _, ...order } = orderSchema.parse(await c.req.json())
    const report = checkBulkRunners(order.participants, await config.get())
    if (report.invalid) {
      throw new ApiError(422, 'INVALID_RUNNERS', 'Some participant details need to be corrected.',
        report.rows.flatMap((r, index) => (r.errors.length ? [{ index, errors: r.errors }] : [])))
    }

    const payload = {
      ...order, idempotency_key, order_type: order.participants.length > 1 ? 'GROUP' : 'INDIVIDUAL', payment_method: 'RAZORPAY',
      participants: order.participants.map(vault.sealRunner),
      payload_hash: vault.hash(JSON.stringify(order)), // keyed, because the text includes Aadhaar numbers
    }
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
      select p.registration_no, p.full_name, p.aadhaar_last4, p.bib_number, p.tshirt_size, p.tshirt_status, p.qr_token, p.bib_collected_at is not null as collected,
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

  // ---------------------------------------------------------------- routes ---
  app.get('/public/routes', async (c) => {
    const routes = await sql`
      select c.code, c.title, r.maps_url, r.map_path is not null as has_map, r.map_path like '%.pdf' as is_pdf,
             extract(epoch from r.updated_at)::bigint as version,
             (select coalesce(json_agg(json_build_object('kind', p.kind, 'name', p.name, 'km', p.km) order by p.km), '[]')
                from route_points p where p.category_id = r.category_id) as points
      from routes r join race_categories c on c.id = r.category_id
      where r.published and c.active order by c.sort_order, c.id`
    c.header('cache-control', 'public, max-age=10, stale-while-revalidate=60')
    return c.json({ routes })
  })

  app.get('/public/routes/:code/map', async (c) => {
    const [r] = await sql`select r.map_path from routes r join race_categories c on c.id = r.category_id
      where r.published and c.code = ${c.req.param('code')}`
    if (!r?.map_path) throw new ApiError(404, 'NOT_FOUND', 'Not found.')
    const { data, error } = await supabase.storage.from('routes').download(r.map_path)
    if (error) throw new Error(`Storage: ${error.message}`)
    c.header('content-type', MAP_TYPES[r.map_path.split('.').pop()!]!)
    c.header('cache-control', 'public, max-age=3600')
    return c.body(await data.arrayBuffer())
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
