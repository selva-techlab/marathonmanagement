import { createServer, type IncomingMessage } from 'node:http'
import { createHmac, randomUUID } from 'node:crypto'

/**
 * Local stand-ins for Razorpay, Supabase Auth and Supabase Storage, for tests
 * and for trying the app without any account. Not used in production.
 *   Admin login: admin@example.test / password   (accounts live in memory)
 */
export const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
export const KEY_SECRET = 'mock_key_secret'
export const WEBHOOK_SECRET = 'mock_webhook_secret'

// A hosted demo is on the open internet, so it gets its own password. Tokens are random everywhere.
const users = new Map([[ADMIN_ID, { email: 'admin@example.test', password: process.env.DEMO_ADMIN_PASSWORD || 'password' }]])
// Random, because a hosted demo exposes these endpoints: only this process may manage accounts.
const SERVER_KEY = randomUUID()
const tokens = new Map<string, string>() // access token -> user id
/** What the last "Forgot password" email would have contained. */
export let lastResetLink = ''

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
    const describe = (id: string) => ({ id, aud: 'authenticated', role: 'authenticated', email: users.get(id)!.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() })
    const newToken = (id: string) => { const t = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp })}.${randomUUID()}`; tokens.set(t, id); return t }
    const isServer = req.headers.authorization === `Bearer ${SERVER_KEY}`
    if (pathname === '/auth/v1/token') {
      const c = JSON.parse(body.toString())
      const found = [...users].find(([, u]) => u.email === c.email && u.password === c.password)
      if (!found) return json({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400)
      return json({ access_token: newToken(found[0]), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: randomUUID(), user: describe(found[0]) })
    }
    if (pathname === '/auth/v1/user') {
      const id = tokens.get(req.headers.authorization?.slice(7) ?? '')
      return id ? json(describe(id)) : json({ msg: 'invalid JWT' }, 401)
    }
    if (pathname === '/auth/v1/recover') {
      const found = [...users].find(([, u]) => u.email === JSON.parse(body.toString()).email)
      if (found) {
        lastResetLink = `${searchParams.get('redirect_to')}#access_token=${newToken(found[0])}&type=recovery`
        console.log(`[demo] password reset link for ${found[1].email}: ${lastResetLink}`)
      }
      return json({})
    }
    if (pathname.startsWith('/auth/v1/admin/users') && isServer) {
      const c = JSON.parse(body.toString()), id = pathname.split('/')[5] ?? randomUUID()
      if (req.method === 'POST' && [...users.values()].some((u) => u.email === c.email)) return json({ code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' }, 422)
      users.set(id, { ...users.get(id)!, ...(c.email && { email: c.email }), password: c.password })
      return json(describe(id))
    }

    // Supabase Storage
    m = /^\/storage\/v1\/object\/upload\/sign\/((?:receipts|routes)\/.+)$/.exec(pathname)
    if (m && req.method === 'POST') return json({ url: `/object/upload/sign/${m[1]}?token=up` })
    if (m && req.method === 'PUT' && searchParams.get('token') === 'up') {
      files.set(m[1]!, { type: req.headers['content-type'] ?? '', data: body })
      return json({ Key: m[1] })
    }
    m = /^\/storage\/v1\/object\/sign\/((?:receipts|routes)\/.+)$/.exec(pathname)
    if (m && req.method === 'POST') return files.has(m[1]!) ? json({ signedURL: `/object/sign/${m[1]}?token=down` }) : json({ message: 'not found' }, 404)
    if (m && searchParams.get('token') === 'down' && files.has(m[1]!)) {
      const f = files.get(m[1]!)!
      return res.writeHead(200, { 'content-type': f.type }).end(f.data)
    }
    if (/^\/storage\/v1\/object\/(receipts|routes)$/.test(pathname) && req.method === 'DELETE') return json([])
    m = /^\/storage\/v1\/object\/(routes\/.+)$/.exec(pathname)
    if (m && isServer && files.has(m[1]!)) return res.writeHead(200, { 'content-type': files.get(m[1]!)!.type }).end(files.get(m[1]!)!.data)

    // Pays an order and returns the webhook, for trying the flow by hand:  POST /mock/pay?order=order_mock…
    if (pathname === '/mock/pay') return json(signedWebhook(mockPayment(searchParams.get('order')!)))
    json({ message: `mock: no route ${req.method} ${pathname}` }, 404)
  })
  return new Promise<{ base: string; close: () => void }>((resolve) =>
    server.listen(port, '127.0.0.1', () => resolve({ base, close: () => { server.closeAllConnections(); server.close() } })))
}

export const mockEnv = (base: string, databaseUrl: string) => ({
  WEB_ORIGIN: 'http://localhost:3000', PUBLIC_API_URL: 'http://localhost:8787', DATABASE_URL: databaseUrl,
  SUPABASE_URL: base, SUPABASE_SECRET_KEY: SERVER_KEY,
  RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET, RAZORPAY_API_URL: base,
  VOLUNTEER_TOKEN_SECRET: 'mock-volunteer-secret-mock-volunteer', WHATSAPP_PROVIDER: 'log',
  AADHAAR_KEY: 'mock-aadhaar-key-mock-aadhaar-key-mock',
})
