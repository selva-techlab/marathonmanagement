export class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly code = '', readonly detail: unknown = null) { super(message) }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * POST that survives a patchy connection: network failures, timeouts and 5xx are
 * retried. Only used for calls that are safe to repeat.
 */
export async function post<T>(url: string, body: unknown, onRetry?: () => void): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const timer = new AbortController()
    const t = setTimeout(() => timer.abort(), 30_000)
    let res: Response | null = null
    try {
      res = await fetch(url, {
        method: 'POST', body: JSON.stringify(body), signal: timer.signal, headers: { 'content-type': 'application/json' },
      })
    } catch { /* offline or timed out */ } finally { clearTimeout(t) }

    if (res && res.status < 500) {
      const data = await res.json().catch(() => ({}))
      if (res.ok) return data as T
      throw new RequestError(res.status, data.message ?? 'The request was refused.', data.code, data.detail)
    }
    if (attempt >= 4) {
      const data = await res?.json().catch(() => null)
      throw new RequestError(res?.status ?? 0, data?.message ?? 'No internet connection. Your details are saved on this phone. Try again when the signal is back.')
    }
    onRetry?.()
    await wait(1500 * attempt)
  }
}

/** True only when the server says so. */
export const isRegistered = (aadhaar: string, api: string): Promise<boolean> =>
  fetch(`${api}/public/aadhaar-check`, { method: 'POST', body: JSON.stringify({ aadhaar }), headers: { 'content-type': 'application/json' } })
    .then(async (r) => r.ok && (await r.json()).registered === true).catch(() => false)

// -------------------------------------------------------------- checkout -----

export interface CreatedOrder {
  id: string
  order_code: string
  status: string
  total_amount_paise: number
  razorpay: { key_id: string; order_id: string } | null
}

/** The key of the mock payment service (apps/api/test). Razorpay never issues it. */
const DEMO_KEY = 'rzp_test_mock'

let checkoutScript: Promise<void> | null = null
/** ~100 KB from Razorpay, so it is fetched when someone starts filling the form, not on page load. */
export function loadCheckout(): Promise<void> {
  checkoutScript ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = () => resolve()
    s.onerror = () => { checkoutScript = null; s.remove(); reject(new Error('The payment window did not load. Your details are saved. Try again.')) }
    document.head.append(s)
  })
  return checkoutScript
}

/** Opens Razorpay. Resolves true when paid, false when the payer closed the window. */
export async function checkout(order: CreatedOrder, payer: { name: string; phone: string; email: string }, eventName: string, api: string) {
  if (order.razorpay!.key_id === DEMO_KEY) {
    if (!confirm(`Demo payment for order ${order.order_code}. No real money is taken. Pay now?`)) return false
    await post(`${api}/demo/pay/${order.razorpay!.order_id}`, {})
    return true
  }
  await loadCheckout()
  return new Promise<boolean>((resolve) => {
    const Razorpay = (window as unknown as { Razorpay: new (o: object) => { open(): void } }).Razorpay
    new Razorpay({
      key: order.razorpay!.key_id, order_id: order.razorpay!.order_id, amount: order.total_amount_paise, currency: 'INR',
      name: eventName, description: `Order ${order.order_code}`,
      prefill: { name: payer.name, contact: `+91${payer.phone}`, email: payer.email },
      theme: { color: '#c8432b' },
      retry: { enabled: true, max_count: 3 },
      handler: async (result: object) => {
        // Only a shortcut: if this fails, the webhook confirms the order anyway.
        await Promise.race([post(`${api}/orders/${order.id}/verify`, result).catch(() => null), wait(8000)])
        resolve(true)
      },
      modal: { ondismiss: () => resolve(false), confirm_close: true },
    }).open()
  })
}
