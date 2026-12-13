import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Env } from '../env'

export interface RazorpayPayment { id: string; order_id: string | null; amount: number; currency: string; status: string }

function matches(expectedHex: string, given: string) {
  const a = Buffer.from(expectedHex), b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}
const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex')

export function createRazorpay(env: Env) {
  const auth = 'Basic ' + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')

  async function call<T>(path: string, body?: object): Promise<T> {
    const res = await fetch(`${env.RAZORPAY_API_URL}/v1${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`Razorpay ${path} returned ${res.status}: ${(await res.text()).slice(0, 300)}`)
    return (await res.json()) as T
  }

  return {
    keyId: env.RAZORPAY_KEY_ID,
    createOrder: (o: { amount: number; receipt: string; orderId: string }) =>
      call<{ id: string }>('/orders', { amount: o.amount, currency: 'INR', receipt: o.receipt, notes: { order_id: o.orderId } }),
    getPayment: (id: string) => call<RazorpayPayment>(`/payments/${encodeURIComponent(id)}`),
    getOrderPayments: (id: string) => call<{ items: RazorpayPayment[] }>(`/orders/${encodeURIComponent(id)}/payments`),
    /** `raw` must be the exact request body, before any JSON parsing. */
    isValidWebhook: (raw: string, signature: string) => matches(hmac(env.RAZORPAY_WEBHOOK_SECRET, raw), signature),
    isValidCallback: (orderId: string, paymentId: string, signature: string) =>
      matches(hmac(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature),
  }
}
export type Razorpay = ReturnType<typeof createRazorpay>
