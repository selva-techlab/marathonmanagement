import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Deps } from '../context'
import { withRetry } from '../db'
import type { RazorpayPayment } from '../services/razorpay'

/**
 * Replies 2xx only after the database has committed. Any other reply makes
 * Razorpay deliver the event again, and UNIQUE(razorpay_payment_id) makes the
 * repeat harmless.
 */
export function webhookRoutes({ sql, razorpay, notifier }: Deps) {
  const app = new Hono()
  app.post('/webhooks/razorpay', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const raw = await c.req.text()
    if (!razorpay.isValidWebhook(raw, c.req.header('x-razorpay-signature') ?? '')) return c.json({ code: 'BAD_SIGNATURE' }, 400)

    const event = JSON.parse(raw) as { event: string; payload: { payment?: { entity: RazorpayPayment } } }
    const payment = event.payload.payment?.entity
    if (event.event !== 'payment.captured' || !payment?.order_id || payment.currency !== 'INR') return c.json({ ignored: true })

    const [row] = await withRetry(() => sql`select confirm_razorpay_payment(${payment.order_id}, ${payment.id}, ${payment.amount}) as o`)
    if (!row!.o) {
      console.warn('[razorpay] captured payment for an unknown order', payment.id, payment.order_id)
      return c.json({ ignored: true })
    }
    void notifier.kick() // sent in the background; the outbox row is already saved
    return c.json({ ok: true })
  })
  return app
}
