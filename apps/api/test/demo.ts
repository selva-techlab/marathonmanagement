/**
 * Runs the API with no accounts: a *_test Postgres database, plus stand-ins for
 * Razorpay and Supabase (mock-services.ts).
 *   npm run demo -w apps/api     local; ERASES the database each time it starts
 *   DEMO=1 npm start             hosted (scripts/start.mjs); keeps the data between restarts
 */
import { randomUUID } from 'node:crypto'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app'
import { connect } from '../src/db'
import { loadEnv } from '../src/env'
import { testAadhaar } from './aadhaar-numbers'
import { ADMIN_ID, mockEnv, mockPayment, signedWebhook, startMocks } from './mock-services'
import { resetDatabase, TEST_URL } from './setup-db'

const hosted = process.env.DEMO === '1'
const sql = connect(TEST_URL, 5)
// The admin row is written last, so a start that failed half way is repeated.
const ready = hosted && (await sql`select to_regclass('public.organisers') is not null as yes`)[0]!.yes
  && (await sql`select 1 from organisers`).length > 0
if (!ready) await resetDatabase()

const mocks = await startMocks(54400)
const base = mockEnv(mocks.base, TEST_URL)
const { app, notifier, vault } = createApp(loadEnv(hosted ? {
  ...base,
  WEB_ORIGIN: process.env.WEB_ORIGIN, PUBLIC_API_URL: process.env.PUBLIC_API_URL,
  SUPABASE_URL: `${process.env.PUBLIC_API_URL}/mock`, // receipt links are opened by the browser
  VOLUNTEER_TOKEN_SECRET: process.env.VOLUNTEER_TOKEN_SECRET ?? base.VOLUNTEER_TOKEN_SECRET,
  CLIENT_IP_HEADER: process.env.CLIENT_IP_HEADER,
} : base), sql)
await vault.check(sql)

// Receipts and route maps go straight from the browser to storage: here, through this API.
app.all('/mock/:service{auth|storage}/*', async (c) => {
  const url = new URL(c.req.url)
  const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
  const headers = new Headers()
  for (const name of ['authorization', 'content-type']) if (c.req.header(name)) headers.set(name, c.req.header(name)!)
  const res = await fetch(mocks.base + url.pathname.replace(/^\/mock/, '') + url.search, {
    method: c.req.method, headers, body: hasBody ? await c.req.arrayBuffer() : undefined,
  })
  return new Response(res.status === 204 ? null : res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/octet-stream', 'content-security-policy': 'sandbox' } })
})
// Stands in for the Razorpay window, then confirms through the real webhook.
app.post('/demo/pay/:order', (c) => {
  const { body, headers } = signedWebhook(mockPayment(c.req.param('order')))
  return app.request('/webhooks/razorpay', { method: 'POST', body, headers })
})

if (!ready) {
  // A few paid runners, so the scanner and dashboard have something to show.
  const names = ['Karthik Raja', 'Meena Karthik', 'Nila Karthik', 'Arun Prakash', 'Divya Lakshmi']
  let n = 0
  for (const group of [names.slice(0, 3), [names[3]!], [names[4]!]]) {
    const [row] = await sql`select create_registration_order(${sql.json({
      idempotency_key: randomUUID(), payload_hash: 'demo', order_type: group.length > 1 ? 'GROUP' : 'INDIVIDUAL', payment_method: 'RAZORPAY',
      payer: { name: group[0]!, phone: '9876543210', email: '' },
      participants: group.map((full_name, i) => ({ full_name, dob: `19${88 + i}-04-12`, gender: i ? 'F' : 'M', category_code: i === 2 ? '5K' : '10K', tshirt_size: ['L', 'M', 'S'][i]!,
        blood_group: 'O+', emergency_name: 'Demo Contact', emergency_phone: '9876500000', ...vault.seal(testAadhaar(++n)) })),
    })}) as o`
    await sql`select settle_order(${row!.o.id}, 'RAZORPAY', ${'pay_demo_' + row!.o.order_code}, ${row!.o.total_amount_paise})`
  }
  await sql`insert into organisers (user_id, email, full_name, role) values (${ADMIN_ID}, 'admin@example.test', 'Demo Admin', 'ADMIN')`
}
await notifier.kick()
serve({ fetch: app.fetch, port: Number(hosted && process.env.PORT) || 8787, hostname: process.env.HOST }, () =>
  console.log(hosted ? 'Demo API ready. Admin: admin@example.test, password: DEMO_ADMIN_PASSWORD' : 'Demo API on http://localhost:8787. Admin: admin@example.test / password'))
