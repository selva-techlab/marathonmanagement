import { randomUUID } from 'node:crypto'
import { BULK_HEADERS } from '@marathon/shared'
import { afterAll, beforeAll, expect, test } from 'vitest'
import * as XLSX from 'xlsx'
import { createApp } from '../src/app'
import { connect } from '../src/db'
import { loadEnv } from '../src/env'
import { ADMIN_ID, mockEnv, mockPayment, signedWebhook, startMocks } from './mock-services'
import { resetDatabase, TEST_URL } from './setup-db'

let app: ReturnType<typeof createApp>['app'], notifier: ReturnType<typeof createApp>['notifier']
let mocks: Awaited<ReturnType<typeof startMocks>>, admin = ''
const sql = connect(TEST_URL, 15)

beforeAll(async () => {
  await resetDatabase()
  await sql`insert into admin_users (user_id, email) values (${ADMIN_ID}, 'admin@example.test')`
  mocks = await startMocks(54400)
  ;({ app, notifier } = createApp(loadEnv(mockEnv(mocks.base, TEST_URL)), sql))
  const login = await fetch(`${mocks.base}/auth/v1/token`, { method: 'POST', body: JSON.stringify({ email: 'admin@example.test', password: 'password' }) })
  admin = (await login.json()).access_token
})
afterAll(async () => { await notifier.kick(); mocks.close(); await sql.end() })

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await app.request(path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
  })
  return { status: res.status, body: (await res.json()) as any }
}
let n = 0
const runner = (over = {}) => ({
  full_name: `Runner ${'abcdefghijklmnopqrstuvwxyz'[n++ % 26]}${'x'.repeat(Math.floor(n / 26))}`, dob: '1995-06-15', gender: 'F', category_code: '10K', tshirt_size: 'M', aadhaar_last4: '', ...over,
})
const order = (participants: object[], over = {}) => ({
  idempotency_key: randomUUID(), order_type: participants.length > 1 ? 'GROUP' : 'INDIVIDUAL', payment_method: 'RAZORPAY',
  payer: { name: 'Selvi K', phone: '+91 98765 43210', email: '' }, participants, ...over,
})
const hook = (w: { body: string; headers: Record<string, string> }) => app.request('/webhooks/razorpay', { method: 'POST', ...w })

test('family order: double click, webhook, WhatsApp, pass', async () => {
  const body = order([runner(), runner(), runner({ category_code: '5K' })])
  const [a, b] = await Promise.all([call('POST', '/orders', body), call('POST', '/orders', body)])
  expect([a.status, b.status].sort()).toEqual([200, 201])
  expect(a.body.id).toBe(b.body.id)
  expect(a.body.razorpay.order_id).toBe(b.body.razorpay.order_id)
  expect(a.body.total_amount_paise).toBe(130000)

  const p = mockPayment(a.body.razorpay.order_id)
  expect((await hook({ ...signedWebhook(p), headers: { 'x-razorpay-signature': 'f'.repeat(64) } })).status).toBe(400)
  expect((await call('GET', `/orders/${a.body.id}`)).body.status).toBe('PENDING_PAYMENT')
  const results = await Promise.all([hook(signedWebhook(p)), hook(signedWebhook(p)), hook(signedWebhook(p))])
  expect(results.map((r) => r.status)).toEqual([200, 200, 200])

  const status = (await call('GET', `/orders/${a.body.id}`)).body
  expect(status.status).toBe('CONFIRMED')
  const pass = (await call('GET', `/public/pass/${status.pass_token}`)).body
  expect(pass.runners.map((r: any) => r.bib_number)).toEqual(['B0001', 'B0002', 'A0001'])
  const single = (await call('GET', `/public/pass/${pass.runners[1].qr_token}`)).body
  expect([single.runners.length, single.master_token]).toEqual([1, null])
  expect((await app.request(`/qr/${status.pass_token}.png`)).headers.get('content-type')).toBe('image/png')

  await notifier.kick()
  const sent = await sql`select status, attempts from notifications where order_id = ${a.body.id}`
  expect([...sent]).toEqual([{ status: 'SENT', attempts: 1 }])
  expect((await call('POST', '/orders', body)).body).toMatchObject({ status: 'CONFIRMED', razorpay: null })
})

test('checkout callback settles once; authorised-only payment does not', async () => {
  const o = (await call('POST', '/orders', order([runner()]))).body
  const verify = (p: ReturnType<typeof mockPayment>, signature = p.signature) =>
    call('POST', `/orders/${o.id}/verify`, { razorpay_order_id: p.order_id, razorpay_payment_id: p.id, razorpay_signature: signature })
  const authorised = mockPayment(o.razorpay.order_id, 'authorized')
  expect((await verify(authorised)).body.status).toBe('PENDING_PAYMENT')
  const p = mockPayment(o.razorpay.order_id)
  expect((await verify(p, '0'.repeat(64))).status).toBe(400)
  const [cb] = await Promise.all([verify(p), hook(signedWebhook(p))])
  expect(cb.body.status).toBe('CONFIRMED')
  expect((await sql`select attention_reason from registration_orders where id = ${o.id}`)[0]!.attention_reason).toBeNull()
})

test('refuses bad input with readable errors', async () => {
  expect((await call('POST', '/orders', order([runner({ aadhaar_last4: '234567890123' })]))).status).toBe(422)
  expect((await call('POST', '/orders', order([runner({ dob: '2012-01-01', category_code: '21.1K' })]))).body.code).toBe('INVALID_RUNNERS')
  expect((await call('POST', '/orders', order([runner()], { payment_method: 'NEFT' }))).status).toBe(422)
  const r = runner()
  expect((await call('POST', '/orders', order([r, r]))).body.code).toBe('INVALID_RUNNERS')
  expect((await call('GET', '/orders/not-an-id')).status).toBe(404)
  expect((await call('GET', '/admin/summary')).status).toBe(401)
  expect((await call('GET', '/admin/summary', undefined, 'forged')).status).toBe(401)
})

const sheet = (rows: unknown[][], header: readonly string[] = BULK_HEADERS) => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[...header], ...rows]), 'Runners')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const upload = async (data: Buffer) => {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(data)], 'list.xlsx'))
  const res = await app.request('/public/bulk/validate', { method: 'POST', body: form })
  return { status: res.status, body: (await res.json()) as any }
}

test('bulk Excel dry run, then NEFT approval', async () => {
  const excelDate = (Date.UTC(2005, 3, 25) - Date.UTC(1899, 11, 30)) / 86400000
  const { body: report } = await upload(sheet([
    ['Anitha S', '2005-04-25', 21, 'F', '2345 6789 0123', '10K', 'S'],
    ['Bala M', excelDate, 21, 'male', 345678901234, '21K', 'xl'],
    ['Too Young', '2016-01-01', 11, 'M', '234567890123', '21.1K', 'M'],
    ['Anitha S', '2005-04-25', 21, 'F', '234567890123', '10K', 'S'],
    ['Bad Date', '25/04/2005', 21, 'F', '1234', '10K', 'M'],
    ['Wrong Age', '2005-04-25', 30, 'F', '234567890123', '10K', 'M'],
    ['', '', '', '', '', '', ''],
  ]))
  expect([report.valid, report.invalid, report.total_paise]).toEqual([2, 4, 130000])
  expect(report.rows[1].runner).toMatchObject({ dob: '2005-04-25', gender: 'M', aadhaar_last4: '1234', category_code: '21.1K', tshirt_size: 'XL' })
  expect(JSON.stringify(report)).not.toMatch(/\d{12}/)
  expect(report.rows[2].errors[0]).toContain('ages 18')
  expect(report.rows[3].errors[0]).toContain('row 2')
  expect(report.rows[4].errors).toHaveLength(2)
  expect(report.rows[5].errors[0]).toContain('does not match')

  expect((await upload(sheet([], ['Name', 'DOB']))).body.fatal).toContain('headings')
  expect((await upload(Buffer.from('Full Name,DOB'))).status).toBe(422)

  const runners = report.rows.filter((r: any) => !r.errors.length).map((r: any) => r.runner)
  const o = (await call('POST', '/orders', order(runners, {
    order_type: 'INSTITUTION', payment_method: 'NEFT', institution: { name: 'Govt Arts College', kind: 'COLLEGE' },
  }))).body
  expect([o.status, o.razorpay]).toEqual(['AWAITING_BANK_APPROVAL', null])
  expect((await call('GET', `/orders/${o.id}`)).body.bank_details.ifsc).toBeDefined()
  expect((await call('POST', '/public/bulk/validate', { runners })).body.rows[0].errors).toEqual(['Already registered'])

  const waiting = (await call('GET', '/admin/orders?view=neft', undefined, admin)).body.orders
  expect(waiting.map((w: any) => w.id)).toEqual([o.id])
  expect((await call('POST', `/admin/orders/${o.id}/approve-neft`, { utr: 'SBIN12345678', amount_paise: 1 }, admin)).body.code).toBe('AMOUNT_MISMATCH')
  expect((await call('POST', `/admin/orders/${o.id}/approve-neft`, { utr: 'SBIN12345678', amount_paise: 130000 }, admin)).body.status).toBe('CONFIRMED')
})

test('blank template round-trips through the validator', async () => {
  const res = await app.request('/public/bulk/template.xlsx')
  const data = Buffer.from(await res.arrayBuffer())
  expect((await upload(data)).body.fatal).toContain('no runners')
  expect(data.length).toBeLessThan(60_000)
})

test('volunteer: approval, PIN lockout, offline batch sync', async () => {
  const me = { full_name: 'Ravi', phone: '9123456780', pin: '246810', role: 'BIB_COUNTER' }
  expect((await call('POST', '/volunteers', me)).status).toBe(201)
  expect((await call('POST', '/volunteers', me)).status).toBe(409)
  const login = (pin = me.pin) => call('POST', '/volunteers/login', { phone: me.phone, pin })
  expect((await login()).body.code).toBe('NOT_APPROVED')
  const [v] = (await call('GET', '/admin/volunteers', undefined, admin)).body.volunteers
  expect(v.pin_hash).toBeUndefined()
  await call('PATCH', `/admin/volunteers/${v.id}`, { status: 'APPROVED' }, admin)
  for (let i = 0; i < 5; i++) expect((await login('000000')).status).toBe(401)
  expect((await login()).status).toBe(429)
  await sql`update volunteers set locked_until = null`
  const { token } = (await login()).body

  const first = (await call('GET', '/expo/runners', undefined, token)).body
  expect(first.runners.length).toBeGreaterThan(3)
  expect(first.runners[0].phone).toBeUndefined()
  const target = first.runners.find((r: any) => r.tshirt_size === 'M')
  const events = [{ client_event_id: randomUUID(), participant_id: target.id, action: 'HANDOVER', bib_handed: true, tshirt_size: 'L', handed_over_at: new Date().toISOString() }]
  expect((await call('POST', '/expo/handovers', { events }, token)).body.results[0].outcome).toBe('APPLIED')
  expect((await call('POST', '/expo/handovers', { events }, token)).body.results[0].outcome).toBe('REPLAY')
  const delta = (await call('GET', `/expo/runners?cursor=${encodeURIComponent(first.cursor)}`, undefined, token)).body
  expect(delta.runners.map((r: any) => [r.id, r.tshirt_status, r.distributed_size])).toEqual([[target.id, 'SWAPPED', 'L']])
  const again = (await call('GET', `/expo/runners?start=1&cursor=${encodeURIComponent(delta.cursor)}`, undefined, token)).body
  expect(again.runners.length).toBeGreaterThanOrEqual(1)

  await call('PATCH', `/admin/volunteers/${v.id}`, { status: 'REJECTED' }, admin)
  expect((await call('GET', '/expo/runners', undefined, token)).status).toBe(401)
  expect((await call('GET', '/admin/summary', undefined, token)).status).toBe(401)
})

test('ledger with receipt, stock edit, summary, CSV', async () => {
  const { path, upload_url } = (await call('POST', '/admin/receipts', { content_type: 'image/jpeg' }, admin)).body
  expect((await fetch(upload_url, { method: 'PUT', body: 'jpeg-bytes', headers: { 'content-type': 'image/jpeg' } })).ok).toBe(true)
  const entry = (await call('POST', '/admin/expenses', {
    entry_type: 'EXPENSE', title: 'Finisher medals', category: 'MEDALS', vendor_name: 'Sri Traders', amount: 1250.5, payment_mode: 'UPI',
    payment_status: 'PENDING', receipt_image_url: path, entry_date: '2026-12-01',
  }, admin)).body
  expect(entry).toMatchObject({ amount: 1250.5, entry_date: '2026-12-01', created_by: 'admin@example.test' })
  const { url } = (await call('GET', `/admin/expenses/${entry.id}/receipt`, undefined, admin)).body
  expect(await (await fetch(url)).text()).toBe('jpeg-bytes')
  const before = (await call('GET', '/admin/expenses', undefined, admin)).body.summary
  await call('PATCH', `/admin/expenses/${entry.id}`, { payment_status: 'PAID' }, admin)
  const after = (await call('GET', '/admin/expenses', undefined, admin)).body.summary
  expect(after.net_cash).toBeCloseTo(before.net_cash - 1250.5)
  expect(after.net_projected).toBeCloseTo(before.net_projected)

  expect((await call('PUT', '/admin/stock/XXL', { total_ordered: 250, damaged_or_buffer: 4 }, admin)).status).toBe(200)
  const { sizes } = (await call('GET', '/admin/stock', undefined, admin)).body
  expect(sizes.find((s: any) => s.size === 'XXL')).toMatchObject({ total_ordered: 250, available: 246 })
  expect((await call('GET', '/admin/summary', undefined, admin)).body.categories).toHaveLength(3)
  const csv = await (await app.request('/admin/participants.csv', { headers: { authorization: `Bearer ${admin}` } })).text()
  expect(csv.split('\r\n').length).toBeGreaterThan(5)
})
