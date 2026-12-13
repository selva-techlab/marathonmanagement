import { createServer, type IncomingMessage } from 'node:http'
import { createHmac } from 'node:crypto'

/**
 * Local stand-ins for Razorpay, Supabase Auth and Supabase Storage, for tests
 * and for trying the app without any account. Not used in production.
 *   Organizer login: admin@example.test / password
 */
export const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
export const KEY_SECRET = 'mock_key_secret'
export const WEBHOOK_SECRET = 'mock_webhook_secret'

// A hosted demo is on the open internet, so it gets its own password and unguessable session tokens.
const PASSWORD = process.env.DEMO_ADMIN_PASSWORD || 'password'
const SESSION = process.env.DEMO_ADMIN_PASSWORD ? createHmac('sha256', PASSWORD).update('session').digest('hex') : 'mock'

const payments = new Map<string, { id: string; order_id: string; amount: number; currency: string; status: string }>()
const orders = new Map<string, number>()
const files = new Map<string, { type: string; data: Buffer }>()
let n = 0

export function mockPayment(order_id: string, status = 'captured', amount = orders.get(order_id) ?? 0) {
  const p = { id: `pay_mock${Date.now()}${++n}`, order_id, amount, currency: 'INR', status }
  payments.set(p.id, p)
  return { ...p, signature: createHmac('sha256', KEY_SECRET).update(`${order_id}|${p.id}`).digest('hex') }
}
export function signedWebhook(entity: object, event = 'payment.captured') {
  const body = JSON.stringify({ event, payload: { payment: { entity } } })
  return { body, headers: { 'x-razorpay-signature': createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex') } }
}

const read = async (req: IncomingMessage) => {
  const parts: Buffer[] = []
  for await (const p of req) parts.push(p as Buffer)
  return Buffer.concat(parts)
}
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')

export function startMocks(port: number) {
  const base = `http://127.0.0.1:${port}`
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url!, base)
    const body = await read(req)
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', '*')
    res.setHeader('access-control-allow-methods', '*')
    const json = (o: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o))
    if (req.method === 'OPTIONS') return res.writeHead(204).end()

    // Razorpay
    if (pathname === '/v1/orders') {
      const id = `order_mock${Date.now()}${++n}`
      orders.set(id, JSON.parse(body.toString()).amount)
      return json({ id })
    }
    let m = /^\/v1\/payments\/(.+)$/.exec(pathname)
    if (m) return json(payments.get(m[1]!) ?? { error: 'no such payment' }, payments.has(m[1]!) ? 200 : 404)
    m = /^\/v1\/orders\/(.+)\/payments$/.exec(pathname)
    if (m) return json({ items: [...payments.values()].filter((p) => p.order_id === m![1]) })

    // Supabase Auth
    const exp = Math.floor(Date.now() / 1000) + 3600
    const user = { id: ADMIN_ID, aud: 'authenticated', role: 'authenticated', email: 'admin@example.test', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
    if (pathname === '/auth/v1/token') {
      const c = JSON.parse(body.toString())
      if (c.email && (c.email !== user.email || c.password !== PASSWORD)) return json({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400)
      if (!c.email && c.refresh_token !== SESSION) return json({ code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400)
      return json({ access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp })}.${SESSION}`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: SESSION, user })
    }
    if (pathname === '/auth/v1/user') return req.headers.authorization?.endsWith(`.${SESSION}`) ? json(user) : json({ msg: 'invalid JWT' }, 401)
    if (pathname === '/auth/v1/logout') return res.writeHead(204).end()

    // Supabase Storage
    m = /^\/storage\/v1\/object\/upload\/sign\/receipts\/(.+)$/.exec(pathname)
    if (m && req.method === 'POST') return json({ url: `/object/upload/sign/receipts/${m[1]}?token=up` })
    if (m && req.method === 'PUT' && searchParams.get('token') === 'up') {
      files.set(m[1]!, { type: req.headers['content-type'] ?? '', data: body })
      return json({ Key: m[1] })
    }
    m = /^\/storage\/v1\/object\/sign\/receipts\/(.+)$/.exec(pathname)
    if (m && req.method === 'POST') return files.has(m[1]!) ? json({ signedURL: `/object/sign/receipts/${m[1]}?token=down` }) : json({ message: 'not found' }, 404)
    if (m && searchParams.get('token') === 'down') {
      const f = files.get(m[1]!)!
      return res.writeHead(200, { 'content-type': f.type }).end(f.data)
    }
    if (pathname === '/storage/v1/object/receipts' && req.method === 'DELETE') return json([])

    // Pays an order and returns the webhook, for trying the flow by hand:  POST /mock/pay?order=order_mock…
    if (pathname === '/mock/pay') return json(signedWebhook(mockPayment(searchParams.get('order')!)))
    json({ message: `mock: no route ${req.method} ${pathname}` }, 404)
  })
  return new Promise<{ base: string; close: () => void }>((resolve) =>
    server.listen(port, '127.0.0.1', () => resolve({ base, close: () => { server.closeAllConnections(); server.close() } })))
}

export const mockEnv = (base: string, databaseUrl: string) => ({
  WEB_ORIGIN: 'http://localhost:3000', PUBLIC_API_URL: 'http://localhost:8787', DATABASE_URL: databaseUrl,
  SUPABASE_URL: base, SUPABASE_SECRET_KEY: 'mock_secret',
  RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET, RAZORPAY_API_URL: base,
  VOLUNTEER_TOKEN_SECRET: 'mock-volunteer-secret-mock-volunteer', WHATSAPP_PROVIDER: 'log',
})
