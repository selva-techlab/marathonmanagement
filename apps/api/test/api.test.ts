import { randomUUID } from 'node:crypto'
import { BULK_HEADERS, toCsv } from '@marathon/shared'
import { afterAll, beforeAll, expect, test } from 'vitest'
import * as XLSX from 'xlsx'
import { createApp } from '../src/app'
import { connect } from '../src/db'
import { loadEnv } from '../src/env'
import { createVault } from '../src/services/aadhaar'
import { testAadhaar } from './aadhaar-numbers'
import { ADMIN_ID, lastResetLink, mockEnv, mockPayment, signedWebhook, startMocks } from './mock-services'
import { resetDatabase, TEST_URL } from './setup-db'

let app: ReturnType<typeof createApp>['app'], notifier: ReturnType<typeof createApp>['notifier']
let mocks: Awaited<ReturnType<typeof startMocks>>, admin = '', helper = ''
const sql = connect(TEST_URL, 15)
const HELPER = { email: 'helper@example.test', full_name: 'Kit Helper', password: 'a-long-password', role: 'VOLUNTEER' }

beforeAll(async () => {
  await resetDatabase()
  await sql`insert into organisers (user_id, email, full_name) values (${ADMIN_ID}, 'admin@example.test', 'Admin')`
  mocks = await startMocks(54400)
  ;({ app, notifier } = createApp(loadEnv(mockEnv(mocks.base, TEST_URL)), sql))
  admin = await signIn('admin@example.test', 'password')
  expect((await call('POST', '/organiser/organisers', HELPER, admin)).status).toBe(201)
  helper = await signIn(HELPER.email, HELPER.password)
})
afterAll(async () => { await notifier.kick(); mocks.close(); await sql.end() })

// Each call comes from its own address unless a test is about the limits. `auth` is a cookie or a scanner token.
let address = 0
function request(method: string, path: string, body?: unknown, auth?: string, ip = `10.0.${address >> 8}.${++address & 255}`) {
  const form = body instanceof FormData
  return app.request(path, {
    method, body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    headers: {
      'x-forwarded-for': ip, ...(!form && { 'content-type': 'application/json' }),
      ...(auth && (auth.startsWith('organiser=') ? { cookie: auth } : { authorization: `Bearer ${auth}` })),
    },
  })
}
async function call(method: string, path: string, body?: unknown, auth?: string, ip?: string) {
  const res = await request(method, path, body, auth, ip)
  return { status: res.status, body: (await res.json()) as any }
}
async function signIn(email: string, password: string) {
  const res = await request('POST', '/organiser/login', { email, password })
  return res.headers.get('set-cookie')?.split(';')[0] ?? ''
}
let n = 0
const runner = (over = {}) => ({
  full_name: `Runner ${'abcdefghijklmnopqrstuvwxyz'[n % 26]}`, dob: '1995-06-15', gender: 'F', category_code: '10K', tshirt_size: 'M',
  aadhaar: testAadhaar(++n), blood_group: '', emergency_name: 'Mani', emergency_phone: '9876500000', ...over,
})
const order = (participants: ReturnType<typeof runner>[], over = {}) => ({
  idempotency_key: randomUUID(), consent: true, payer: { name: 'Selvi K', phone: '+91 98765 43210', email: '' }, participants, ...over,
})
const hook = (w: { body: string; headers: Record<string, string> }) => app.request('/webhooks/razorpay', { method: 'POST', ...w })
async function paidOrder(participants: ReturnType<typeof runner>[]) {
  const o = (await call('POST', '/orders', order(participants))).body
  await hook(signedWebhook(mockPayment(o.razorpay.order_id)))
  return o
}

test('family order: double click, webhook, WhatsApp, pass with masked Aadhaar', async () => {
  const body = order([runner(), runner({ blood_group: 'UNKNOWN' }), runner({ category_code: '5K', blood_group: 'AB-' })])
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
  expect(pass.runners[0].aadhaar_last4).toBe(body.participants[0]!.aadhaar.slice(-4))
  expect(JSON.stringify([status, pass])).not.toContain(body.participants[0]!.aadhaar)
  const single = (await call('GET', `/public/pass/${pass.runners[1].qr_token}`)).body
  expect([single.runners.length, single.master_token]).toEqual([1, null])
  expect((await app.request(`/qr/${status.pass_token}.png`)).headers.get('content-type')).toBe('image/png')

  await notifier.kick()
  const sent = await sql`select status, attempts from notifications where order_id = ${a.body.id}`
  expect([...sent]).toEqual([{ status: 'SENT', attempts: 1 }])
  expect((await call('POST', '/orders', body)).body).toMatchObject({ status: 'CONFIRMED', razorpay: null })

  const rows = await sql`select phone, group_id, registration_source from participants where order_id = ${a.body.id}`
  expect(new Set(rows.map((r) => `${r.phone}|${r.group_id}|${r.registration_source}`)).size).toBe(1) // one shared mobile, one family
  expect(rows[0]!.group_id).not.toBeNull()
})

test('Aadhaar is encrypted in the database, and the right key is required', async () => {
  const r = runner()
  await paidOrder([r])
  const [row] = await sql`select * from participants where aadhaar_last4 = ${r.aadhaar.slice(-4)} order by created_at desc limit 1`
  expect(JSON.stringify(row)).not.toContain(r.aadhaar)
  const vault = createVault(mockEnv('', '').AADHAAR_KEY)
  expect(vault.decrypt(row!.aadhaar)).toBe(r.aadhaar)
  expect(vault.seal(r.aadhaar).aadhaar).not.toBe(row!.aadhaar)
  expect(vault.seal(r.aadhaar).aadhaar_hash).toBe(row!.aadhaar_hash)
  await vault.check(sql)
  await expect(createVault('another-key-another-key-another-key').check(sql)).rejects.toThrow('AADHAAR_KEY')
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

test('a bad or used Aadhaar never reaches payment', async () => {
  const before = (await sql`select count(*) as n from registration_orders`)[0]!.n
  for (const aadhaar of ['', '12345', '234567890123', '1' + testAadhaar(900).slice(1)])
    expect((await call('POST', '/orders', order([runner({ aadhaar })]))).body.code).toBe('INVALID_RUNNERS')
  const twice = runner()
  expect((await call('POST', '/orders', order([twice, { ...runner(), aadhaar: twice.aadhaar }]))).body.code).toBe('INVALID_RUNNERS')
  expect((await sql`select count(*) as n from registration_orders`)[0]!.n).toBe(before)

  const used = runner()
  expect((await call('POST', '/public/aadhaar-check', { aadhaar: used.aadhaar })).body).toEqual({ registered: false })
  await paidOrder([used])
  expect((await call('POST', '/public/aadhaar-check', { aadhaar: used.aadhaar })).body).toEqual({ registered: true })
  const again = await call('POST', '/orders', order([runner(), { ...used, full_name: 'Another Name' }], { payer: { name: 'Other', phone: '9000000001' } }))
  expect([again.status, again.body.message, again.body.detail]).toEqual([409, 'This Aadhaar number is already registered.', ['Another Name']])
})

test('refuses bad input with readable errors', async () => {
  expect((await call('POST', '/orders', order([runner({ dob: '2012-01-01', category_code: '21K' })]))).body.code).toBe('INVALID_RUNNERS')
  expect((await call('POST', '/orders', order([runner({ emergency_phone: '123' })]))).body.code).toBe('INVALID_RUNNERS')
  expect((await call('POST', '/orders', order([runner({ blood_group: 'Z' })]))).body.code).toBe('INVALID_RUNNERS')
  expect((await call('POST', '/orders', order([runner()], { consent: false }))).status).toBe(422)
  expect((await call('GET', '/orders/not-an-id')).status).toBe(404)
  // The bulk upload is gone from the public side.
  expect((await call('GET', '/public/bulk/template.xlsx')).status).toBe(404)
})

// ------------------------------------------------------------ organisers -----

/** Every portal address, so a new route cannot be forgotten here without the count below changing. */
const portalRoutes = () => app.routes.filter((r) => r.path.startsWith('/organiser/') && r.method !== 'ALL' && !/\/(login|logout|forgot-password|reset-password)$/.test(r.path))
const fill = (path: string) => path.replace(/:file\{.*\}/, 'registrations.csv').replace(/:[a-z]+/g, () => '11111111-1111-4111-8111-111111111111')

test('every portal route is closed without a session; the Volunteer role can only view and check in', async () => {
  const routes = portalRoutes()
  expect(routes.length).toBeGreaterThan(35)
  const open: string[] = []
  for (const r of routes) {
    expect([r.path, (await request(r.method, fill(r.path), r.method === 'GET' ? undefined : {})).status]).toEqual([r.path, 401])
    expect((await request(r.method, fill(r.path), r.method === 'GET' ? undefined : {}, 'organiser=forged')).status).toBe(401)
    if ((await request(r.method, fill(r.path), r.method === 'GET' ? undefined : {}, helper)).status !== 403) open.push(`${r.method} ${r.path.slice(10)}`)
  }
  expect([...new Set(open)].sort()).toEqual(['GET /dashboard', 'GET /me', 'GET /registrations', 'GET /registrations/:id', 'POST /registrations/:id/check-in'])
})

test('sessions: cookie flags, one answer for every failure, other sites, sign out', async () => {
  const res = await request('POST', '/organiser/login', { email: 'ADMIN@example.test', password: 'password' })
  expect(res.headers.get('set-cookie')).toMatch(/HttpOnly.*SameSite=Strict|SameSite=Strict.*HttpOnly/)
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  expect((await sql`select 1 from organiser_sessions where token_hash = ${cookie.slice(10)}`).length).toBe(0) // only a hash is stored
  const wrong = await call('POST', '/organiser/login', { email: 'admin@example.test', password: 'nope' })
  const unknown = await call('POST', '/organiser/login', { email: 'nobody@example.test', password: 'nope' })
  expect([wrong.status, wrong.body]).toEqual([unknown.status, unknown.body])
  const foreign = await app.request('/organiser/stock-threshold', { method: 'PUT', body: '{"threshold":1}', headers: { cookie, origin: 'https://evil.example' } })
  expect(foreign.status).toBe(403)
  for (const path of ['login', 'logout', 'forgot-password', 'reset-password'])
    expect((await app.request(`/organiser/${path}`, { method: 'POST', body: '{}', headers: { cookie, origin: 'https://evil.example' } })).status).toBe(403)
  expect((await call('GET', '/organiser/me', undefined, cookie)).status).toBe(200)
  await call('POST', '/organiser/logout', {}, cookie)
  expect((await call('GET', '/organiser/me', undefined, cookie)).status).toBe(401)
  await sql`update organiser_sessions set expires_at = now() - interval '1 second' where user_id <> ${ADMIN_ID}`
  expect((await call('GET', '/organiser/me', undefined, helper)).status).toBe(401)
  helper = await signIn(HELPER.email, HELPER.password)
})

test('forgot password, remove and add back an organiser', async () => {
  const other = { email: 'second@example.test', full_name: 'Second', password: 'first-password', role: 'ADMIN' }
  await call('POST', '/organiser/organisers', other, admin)
  expect((await call('POST', '/organiser/organisers', other, admin)).status).toBe(409)
  expect((await call('POST', '/organiser/organisers', { ...other, email: 'x@example.test', password: 'short' }, admin)).status).toBe(422)
  const session = await signIn(other.email, other.password)

  expect((await call('POST', '/organiser/forgot-password', { email: 'nobody@example.test' })).body).toEqual({ ok: true })
  expect((await call('POST', '/organiser/forgot-password', { email: other.email })).body).toEqual({ ok: true })
  await expect.poll(() => lastResetLink).toContain('/organiser/reset#access_token=')
  const token = /access_token=([^&]+)/.exec(lastResetLink)![1]
  expect((await call('POST', '/organiser/reset-password', { token: 'forged', password: 'second-password' })).status).toBe(401)
  expect((await call('POST', '/organiser/reset-password', { token, password: 'second-password' })).status).toBe(200)
  expect((await call('GET', '/organiser/me', undefined, session)).status).toBe(401) // old sessions end
  expect(await signIn(other.email, other.password)).toBe('')
  const fresh = await signIn(other.email, 'second-password')

  const { organisers } = (await call('GET', '/organiser/organisers', undefined, admin)).body
  const id = organisers.find((o: any) => o.email === other.email).user_id
  expect((await call('DELETE', `/organiser/organisers/${ADMIN_ID}`, undefined, admin)).body.code).toBe('YOURSELF')
  expect((await call('DELETE', `/organiser/organisers/${id}`, undefined, admin)).status).toBe(200)
  expect((await call('GET', '/organiser/me', undefined, fresh)).status).toBe(401)
  expect(await signIn(other.email, 'second-password')).toBe('')
  expect((await call('POST', '/organiser/organisers', { ...other, role: 'VOLUNTEER' }, admin)).status).toBe(201)
  expect((await call('GET', '/organiser/me', undefined, await signIn(other.email, other.password))).body.role).toBe('VOLUNTEER')
})

test('rate limits: sign-in per account, registration per address', async () => {
  const tries = []
  for (let i = 0; i < 10; i++) tries.push((await call('POST', '/organiser/login', { email: 'target@example.test', password: 'x' })).status)
  expect(tries).toEqual([...Array(8).fill(401), 429, 429])
  const orders = []
  for (let i = 0; i < 42; i++) orders.push((await call('POST', '/orders', {}, undefined, '203.0.113.9')).status)
  expect(orders.filter((s) => s === 429)).toHaveLength(2)
  expect((await call('POST', '/orders', {}, undefined, '203.0.113.10')).status).toBe(422)
})

test('registrations: search, filters, masked for volunteers, edit, audit', async () => {
  const r = runner({ full_name: 'Thenmozhi P', tshirt_size: 'XL', gender: 'O' })
  await paidOrder([r])
  const find = async (query: string, who = admin) => (await call('GET', `/organiser/registrations?${query}`, undefined, who)).body
  for (const q of ['thenmo', r.aadhaar.slice(-4)]) expect((await find(`q=${q}`)).rows.map((x: any) => x.full_name)).toContain('Thenmozhi P')
  expect((await find('q=9876543210')).total).toBeGreaterThan(3)
  expect((await find('size=XL&gender=O&category=10K&status=PAID')).total).toBe(1)
  expect((await find('size=XL&gender=O&status=PENDING')).total).toBe(0)
  expect((await find('q=%25')).total).toBe(0) // % is text, not a wildcard
  expect(JSON.stringify(await find('q=thenmo'))).not.toContain(r.aadhaar)

  const id = (await find('q=thenmo')).rows[0].id
  const forVolunteer = (await call('GET', `/organiser/registrations/${id}`, undefined, helper)).body
  expect(forVolunteer.aadhaar).toBe(`XXXX-XXXX-${r.aadhaar.slice(-4)}`)
  expect((await call('GET', `/organiser/registrations/${id}`, undefined, admin)).body.aadhaar).toBe(r.aadhaar)

  expect((await call('PATCH', `/organiser/registrations/${id}`, { aadhaar: '234567890123' }, admin)).status).toBe(422)
  const replacement = testAadhaar(5000)
  expect((await call('PATCH', `/organiser/registrations/${id}`, { full_name: 'Thenmozhi Periyasamy', blood_group: 'B+', aadhaar: replacement }, admin)).status).toBe(200)
  const after = (await call('GET', `/organiser/registrations/${id}`, undefined, admin)).body
  expect(after).toMatchObject({ full_name: 'Thenmozhi Periyasamy', blood_group: 'B+', aadhaar: replacement })
  expect(after.history[0]).toMatchObject({ actor: 'admin@example.test', action: 'EDIT_PARTICIPANT', detail: { full_name: ['Thenmozhi P', 'Thenmozhi Periyasamy'] } })
  expect(JSON.stringify(after.history)).not.toContain(replacement)
})

test('download: full Aadhaar as text, respects filters, recorded in the audit log', async () => {
  await paidOrder([runner({ full_name: 'Download Me', tshirt_size: 'XXL', blood_group: 'O-' })])
  const all = await (await request('GET', '/organiser/export/registrations.csv', undefined, admin)).text()
  const res = await request('GET', '/organiser/export/registrations.xlsx?size=XXL&q=', undefined, admin)
  expect(res.headers.get('content-disposition')).toContain('registrations.xlsx')
  const sheet = XLSX.read(await res.arrayBuffer(), { type: 'array' }).Sheets['Registrations']!
  const rows = XLSX.utils.sheet_to_json<any>(sheet)
  expect(Object.keys(rows[0])).toEqual(['Registration ID', 'Name', 'Aadhaar Number', 'DOB', 'Gender', 'Category', 'T-shirt Size', 'Blood Group', 'Mobile', 'Payment Status'])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ Name: 'Download Me', 'Aadhaar Number': testAadhaar(n), 'Blood Group': 'O-', 'Payment Status': 'Paid' })
  expect(sheet['C2'].t).toBe('s')
  const { entries } = (await call('GET', '/organiser/audit', undefined, admin)).body
  const logs = entries.filter((e: any) => e.action === 'DOWNLOAD_REGISTRATIONS')
  expect(logs[0]).toMatchObject({ actor: 'admin@example.test', detail: { rows: 1, format: 'xlsx', filters: { size: 'XXL' } } })
  expect(logs[1].detail.rows).toBe(all.split('\r\n').length - 1)
})

const sheetFile = (rows: unknown[][], header: readonly string[] = BULK_HEADERS) => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[...header], ...rows]), 'Participants')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const upload = async (data: Buffer, name = 'list.xlsx') => {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(data)], name))
  return call('POST', '/organiser/bulk/validate', form, admin)
}

test('bulk: preview with reasons, import only valid rows, all three payment modes', async () => {
  const known = runner()
  await paidOrder([known])
  const A = (k: number) => testAadhaar(7000 + k)
  const excelDate = (Date.UTC(2005, 3, 25) - Date.UTC(1899, 11, 30)) / 86400000
  const line = (...over: unknown[]) => ['Anitha S', A(1), '2005-04-25', 'F', '10K', 'S', 'Mani', '9876500000', '', ''].map((v, i) => over[i] ?? v)
  const rows = [
    line(), line('Bala M', Number(A(2)), excelDate, 'male', '21.1K', 'xl', undefined, undefined, '9123456789', 'o+'),
    line('Too Young', A(3), '2016-01-01', 'M', '21K'), line('Same Aadhaar'), line('Bad Number', '234567890123'), line('Known', known.aadhaar),
    ['', '', '', '', '', '', '', '', '', ''],
  ]
  const { body: report } = await upload(sheetFile(rows))
  expect([report.valid, report.invalid, report.total_paise]).toEqual([2, 4, 130000])
  expect(report.rows[1].runner).toMatchObject({ dob: '2005-04-25', gender: 'M', aadhaar: A(2), category_code: '21K', tshirt_size: 'XL', phone: '9123456789', blood_group: 'O+' })
  expect(report.rows.slice(2).map((r: any) => r.errors[0])).toEqual([
    expect.stringContaining('ages 18'), 'Same Aadhaar number as row 2', expect.stringContaining('not a valid Aadhaar'), 'This Aadhaar number is already registered.'])
  const csv = await upload(Buffer.from(toCsv([[...BULK_HEADERS], ...rows.slice(2)])), 'list.csv')
  expect([csv.body.valid, csv.body.invalid]).toEqual([1, 3]) // "Same Aadhaar" is fine when row 2 is not in the file
  expect((await upload(sheetFile([], ['Name', 'DOB']))).body.fatal).toContain('headings')
  expect((await upload(Buffer.from([0xff, 0xfe, 0, 1]))).status).toBe(422)

  expect((await call('POST', '/organiser/institutions', { name: 'Govt Arts College', kind: 'COLLEGE', contact_person: 'Mala', contact_phone: '123' }, admin)).status).toBe(422)
  const inst = (await call('POST', '/organiser/institutions', { name: 'Govt Arts College', kind: 'COLLEGE', contact_person: 'Mala', contact_phone: '9444444444', address: 'Namakkal' }, admin)).body
  const runners = report.rows.filter((r: any) => !r.errors.length).map((r: any) => r.runner)
  const importing = (over: object) => call('POST', '/organiser/bulk/import', { idempotency_key: randomUUID(), institution_id: inst.id, runners, ...over }, admin)
  expect((await importing({ payment_mode: 'FREE', runners: [...runners, { ...runners[0], aadhaar: '234567890123' }] })).body.code).toBe('INVALID_RUNNERS')
  const key = { payment_mode: 'INVOICE', idempotency_key: randomUUID() }
  const o = (await importing(key)).body
  expect([o.status, o.imported, o.total_amount_paise]).toEqual(['AWAITING_BANK_APPROVAL', 2, 130000])
  expect((await importing(key)).body.id).toBe(o.id) // pressed twice
  expect((await upload(sheetFile(rows))).body.valid).toBe(0)
  const people = await sql`select phone, registration_source, institution_id from participants where order_id = ${o.id} order by position`
  expect([...people]).toEqual([{ phone: '9444444444', registration_source: 'bulk', institution_id: inst.id }, { phone: '9123456789', registration_source: 'bulk', institution_id: inst.id }])

  expect((await call('GET', `/orders/${o.id}`)).body.bank_details.ifsc).toBeDefined()
  expect((await call('GET', '/organiser/registrations?status=INVOICE_DUE', undefined, admin)).body.total).toBe(2)
  expect((await call('GET', '/organiser/orders?view=neft', undefined, admin)).body.orders.map((w: any) => w.id)).toEqual([o.id])
  expect((await call('POST', `/organiser/orders/${o.id}/approve-neft`, { utr: 'SBIN12345678', amount_paise: 1 }, admin)).body.code).toBe('AMOUNT_MISMATCH')
  expect((await call('POST', `/organiser/orders/${o.id}/approve-neft`, { utr: 'SBIN12345678', amount_paise: 130000 }, admin)).body.status).toBe('CONFIRMED')

  const more = (k: number) => [{ ...runners[0], aadhaar: A(k) }]
  expect((await importing({ payment_mode: 'OFFLINE', reference: 'CASH 14', runners: more(10) })).body.status).toBe('CONFIRMED')
  expect((await importing({ payment_mode: 'FREE', runners: more(11) })).body).toMatchObject({ status: 'CONFIRMED', total_amount_paise: 0 })
  const [i] = (await call('GET', '/organiser/institutions', undefined, admin)).body.institutions
  expect(i).toMatchObject({ name: 'Govt Arts College', confirmed: 4 })
})

test('1000-row file: validated and imported', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ['Student Name', testAadhaar(20000 + i), '2005-04-25', i % 2 ? 'M' : 'F', '5K', ['S', 'M', 'L', 'XL'][i % 4], 'Parent', '9876500000', '', ''])
  const report = (await upload(sheetFile(rows))).body
  expect([report.valid, report.invalid]).toEqual([1000, 0])
  const [inst] = (await call('GET', '/organiser/institutions', undefined, admin)).body.institutions
  const res = await call('POST', '/organiser/bulk/import', { idempotency_key: randomUUID(), institution_id: inst.id, payment_mode: 'OFFLINE', runners: report.rows.map((r: any) => r.runner) }, admin)
  expect([res.status, res.body.status]).toEqual([201, 'CONFIRMED'])
}, 60_000)

test('blank template round-trips through the validator', async () => {
  const data = Buffer.from(await (await request('GET', '/organiser/bulk/template.xlsx', undefined, admin)).arrayBuffer())
  expect((await upload(data)).body.fatal).toContain('no runners')
  expect(data.length).toBeLessThan(80_000)
})

test('kit counter check-in by a Volunteer organiser', async () => {
  await paidOrder([runner({ full_name: 'Kit Person' })])
  const { rows: [p] } = (await call('GET', '/organiser/registrations?q=Kit Person', undefined, helper)).body
  expect((await call('GET', `/organiser/registrations?q=${p.registration_no}`, undefined, helper)).body.total).toBe(1)
  const give = (b: object) => call('POST', `/organiser/registrations/${p.id}/check-in`, b, helper)
  expect((await give({ bib: false, tshirt_size: 'ZZ' })).body.code).toBe('UNKNOWN_SIZE')
  expect((await give({ bib: true, tshirt_size: 'M' })).status).toBe(200)
  expect((await give({ bib: true, tshirt_size: 'M' })).body.code).toBe('ALREADY_COLLECTED')
  expect((await give({ bib: false, tshirt_size: 'L', exchange: true })).status).toBe(200)
  const now = (await call('GET', `/organiser/registrations/${p.id}`, undefined, helper)).body
  expect(now).toMatchObject({ distributed_size: 'L', tshirt_status: 'SWAPPED' })
  expect(now.history.map((h: any) => [h.actor, h.action])).toEqual([[HELPER.email, 'CHECK_IN'], [HELPER.email, 'CHECK_IN']])
})

test('route maps: hidden until published, file and points on the public page', async () => {
  const put = (b: object) => call('PUT', '/organiser/routes/5K', b, admin)
  expect((await put({ published: true })).body.code).toBe('NO_MAP')
  expect((await put({ maps_url: 'https://evil.example/maps' })).status).toBe(422)
  expect((await put({ maps_url: 'javascript:alert(1)' })).status).toBe(422)
  expect((await put({ maps_url: '<iframe src="https://www.google.com/maps/embed?pb=abc&amp;x=1" width="600"></iframe>' })).status).toBe(200)
  const { path, upload_url } = (await call('POST', '/organiser/routes/upload', { content_type: 'image/png' }, admin)).body
  expect((await fetch(upload_url, { method: 'PUT', body: 'png-bytes', headers: { 'content-type': 'image/png' } })).ok).toBe(true)
  await put({ map_path: path })
  await call('POST', '/organiser/routes/5K/points', { kind: 'WATER', name: 'Bus stand', km: 2.5 }, admin)
  await call('POST', '/organiser/routes/5K/points', { kind: 'MEDICAL', name: 'GH', km: 1 }, admin)
  expect((await call('GET', '/public/routes')).body.routes).toEqual([])
  expect((await call('GET', '/public/routes/5K/map')).status).toBe(404)
  await put({ published: true })
  const [route] = (await call('GET', '/public/routes')).body.routes
  expect(route).toMatchObject({ code: '5K', maps_url: 'https://www.google.com/maps/embed?pb=abc&x=1', has_map: true, is_pdf: false, points: [{ name: 'GH', km: 1 }, { name: 'Bus stand', km: 2.5 }] })
  expect(await (await request('GET', '/public/routes/5K/map')).text()).toBe('png-bytes')
  expect((await call('GET', '/public/config')).body.has_routes).toBe(true)
})

test('settings: categories, ages, fees, sizes and dates reach the public form', async () => {
  const s = (await call('GET', '/organiser/settings', undefined, admin)).body
  expect((await call('POST', '/organiser/settings/categories', { code: '3K', title: 'Kids run', min_age: 5, max_age: 12, fee_paise: 15000, bib_prefix: 'A', places: 5 }, admin)).body.code).toBe('PREFIX_USED')
  expect((await call('POST', '/organiser/settings/categories', { code: '3K', title: 'Kids run', min_age: 5, max_age: 12, fee_paise: 15000, bib_prefix: 'K', places: 2 }, admin)).status).toBe(201)
  expect((await call('PUT', '/organiser/settings/sizes', { sizes: ['kids 28', 'XS', 'S', 'M', 'L', 'XL', 'XXL'] }, admin)).status).toBe(200)
  await call('PUT', '/organiser/stock/KIDS 28', { total_ordered: 10, damaged_or_buffer: 0 }, admin)
  await call('PUT', '/organiser/settings/sizes', { sizes: ['KIDS 28', 'XS', 'S', 'M', 'L', 'XL', 'XXL'] }, admin) // also refreshes the cached config
  const config = (await call('GET', '/public/config')).body
  expect(config.sizes[0]).toBe('KIDS 28')
  const kid = (over = {}) => runner({ dob: '2018-05-05', category_code: '3K', tshirt_size: 'KIDS 28', ...over })
  expect((await call('POST', '/orders', order([kid(), kid()]))).status).toBe(201)
  expect((await call('POST', '/orders', order([kid({ category_code: '10K' })]))).body.code).toBe('INVALID_RUNNERS')
  await call('PUT', '/organiser/settings/categories/3K', { title: 'Kids run', min_age: 5, max_age: 12, fee_paise: 20000, active: true, add_places: 10 }, admin)
  const [k] = await sql`select count(*) as n, max(bib_number) as last from bib_inventory where bib_number like 'K%'`
  expect(k).toEqual({ n: 12, last: 'K0012' })

  const event = { ...s.event, registration_opens: '2026-01-01', registration_closes: '2026-01-02' }
  expect((await call('PUT', '/organiser/settings/event', { ...event, registration_closes: '2025-01-01' }, admin)).status).toBe(422)
  await call('PUT', '/organiser/settings/event', event, admin)
  expect((await call('GET', '/public/config')).body.registration_open).toBe(false)
  expect((await call('POST', '/orders', order([runner()]))).body.code).toBe('REGISTRATION_CLOSED')
  await call('PUT', '/organiser/settings/event', { ...event, registration_opens: null, registration_closes: null }, admin)
  expect((await call('GET', '/public/config')).body.registration_open).toBe(true)
})

test('scanner volunteer: approval, PIN lockout, offline batch sync', async () => {
  const me = { full_name: 'Ravi', phone: '9123456780', pin: '246810', role: 'BIB_COUNTER' }
  expect((await call('POST', '/volunteers', me)).status).toBe(201)
  expect((await call('POST', '/volunteers', me)).status).toBe(409)
  const login = (pin = me.pin) => call('POST', '/volunteers/login', { phone: me.phone, pin })
  expect((await login()).body.code).toBe('NOT_APPROVED')
  const [v] = (await call('GET', '/organiser/volunteers', undefined, admin)).body.volunteers
  expect(v.pin_hash).toBeUndefined()
  await call('PATCH', `/organiser/volunteers/${v.id}`, { status: 'APPROVED' }, admin)
  for (let i = 0; i < 5; i++) expect((await login('000000')).status).toBe(401)
  expect((await login()).status).toBe(429)
  await sql`update volunteers set locked_until = null`
  const { token } = (await login()).body

  let page = (await call('GET', '/expo/runners', undefined, token)).body
  const runners = [...page.runners]
  while (page.more) { page = (await call('GET', `/expo/runners?cursor=${encodeURIComponent(page.cursor)}`, undefined, token)).body; runners.push(...page.runners) }
  expect(runners.length).toBeGreaterThan(1000)
  expect(Object.keys(runners[0])).not.toContain('phone')
  expect(JSON.stringify(runners[0])).not.toMatch(/v1\.|aadhaar_hash/)
  const target = runners.find((r: any) => r.tshirt_size === 'M' && r.tshirt_status === 'RESERVED')
  const events = [{ client_event_id: randomUUID(), participant_id: target.id, action: 'HANDOVER', bib_handed: true, tshirt_size: 'L', handed_over_at: new Date().toISOString() }]
  expect((await call('POST', '/expo/handovers', { events }, token)).body.results[0].outcome).toBe('APPLIED')
  expect((await call('POST', '/expo/handovers', { events }, token)).body.results[0].outcome).toBe('REPLAY')
  const delta = (await call('GET', `/expo/runners?cursor=${encodeURIComponent(page.cursor)}`, undefined, token)).body
  expect(delta.runners.map((r: any) => [r.id, r.tshirt_status, r.distributed_size])).toEqual([[target.id, 'SWAPPED', 'L']])

  await call('PATCH', `/organiser/volunteers/${v.id}`, { status: 'REJECTED' }, admin)
  expect((await call('GET', '/expo/runners', undefined, token)).status).toBe(401)
  expect((await call('GET', '/organiser/dashboard', undefined, token)).status).toBe(401)
})

test('expenses with receipt, filters and Excel; stock threshold; dashboard', async () => {
  const { path, upload_url } = (await call('POST', '/organiser/receipts', { content_type: 'image/jpeg' }, admin)).body
  expect((await fetch(upload_url, { method: 'PUT', body: 'jpeg-bytes', headers: { 'content-type': 'image/jpeg' } })).ok).toBe(true)
  const expense = (over = {}) => call('POST', '/organiser/expenses', {
    entry_type: 'EXPENSE', title: 'Finisher medals', category: 'MEDALS', vendor_name: 'Sri Traders', paid_by: 'Kumar', amount: 1250.5, payment_mode: 'UPI',
    payment_status: 'PENDING', entry_date: '2026-12-01', ...over,
  }, admin)
  const entry = (await expense({ receipt_image_url: path })).body
  expect(entry).toMatchObject({ amount: 1250.5, paid_by: 'Kumar', entry_date: '2026-12-01', created_by: 'admin@example.test' })
  for (const category of ['BIBS', 'MARKETING', 'MEDICAL']) expect((await expense({ category, entry_date: '2026-11-01' })).status).toBe(201)
  const { url } = (await call('GET', `/organiser/expenses/${entry.id}/receipt`, undefined, admin)).body
  expect(await (await fetch(url)).text()).toBe('jpeg-bytes')
  const list = async (q = '') => (await call('GET', `/organiser/expenses?${q}`, undefined, admin)).body
  expect([(await list()).entries.length, (await list('category=BIBS')).entries.length, (await list('from=2026-11-15')).entries.length, (await list('q=kumar&to=2026-11-15')).entries.length]).toEqual([4, 1, 1, 3])
  const before = (await list()).summary
  await call('PATCH', `/organiser/expenses/${entry.id}`, { payment_status: 'PAID' }, admin)
  const after = (await list()).summary
  expect(after.net_cash).toBeCloseTo(before.net_cash - 1250.5)
  const book = XLSX.read(await (await request('GET', '/organiser/export/expenses.xlsx?category=BIBS', undefined, admin)).arrayBuffer(), { type: 'array' })
  const cells = XLSX.utils.sheet_to_json<any[]>(book.Sheets['Expenses']!, { header: 1 })
  expect([cells[1]![2], cells.at(-1)!.at(-1)]).toEqual(['Bibs', 1250.5])

  const low = async () => (await call('GET', '/organiser/stock', undefined, admin)).body.sizes.find((s: any) => s.size === 'XXL').is_low
  expect((await call('PUT', '/organiser/stock/XXL', { total_ordered: 50, damaged_or_buffer: 4 }, admin)).status).toBe(200)
  expect(await low()).toBe(false)
  await call('PUT', '/organiser/stock-threshold', { threshold: 60 }, admin)
  expect(await low()).toBe(true)

  const d = (await call('GET', '/organiser/dashboard', undefined, admin)).body
  const sum = (rows: any[]) => rows.reduce((t, r) => t + r.n, 0)
  expect(d.totals.confirmed).toBeGreaterThan(1000)
  expect([sum(d.categories), sum(d.genders), sum(d.sizes), sum(d.days)]).toEqual(Array(4).fill(d.totals.confirmed))
  expect(d.money.collected / 100).toBe(d.money.ledger.registration_income)
  expect(d.totals.low_sizes).toContain('XXL')
  expect((await call('GET', '/organiser/dashboard', undefined, helper)).body.money).toBeNull()
})
