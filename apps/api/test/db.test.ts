import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeEach, expect, test } from 'vitest'
import { resetDatabase, TEST_URL } from './setup-db'

const sql = postgres(TEST_URL, { max: 40, prepare: false, onnotice: () => {} })
beforeEach(resetDatabase)
afterAll(() => sql.end())

type Runner = { full_name: string; dob: string; gender: string; category_code: string; tshirt_size: string; aadhaar: string; aadhaar_hash: string; aadhaar_last4: string }
let n = 0
const runner = (over: Partial<Runner> = {}): Runner => ({
  full_name: `Runner ${++n}`, dob: '1995-06-15', gender: 'M', category_code: '10K', tshirt_size: 'M',
  aadhaar: 'ciphertext', aadhaar_hash: `hash${n}`, aadhaar_last4: String(n % 10000).padStart(4, '0'), ...over,
})
const payload = (participants: Runner[], over: Record<string, unknown> = {}) => ({
  idempotency_key: randomUUID(), payload_hash: 'h',
  order_type: participants.length === 1 ? 'INDIVIDUAL' : 'GROUP', payment_method: 'RAZORPAY',
  payer: { name: 'Payer', phone: '9876543210', email: '' }, participants, ...over,
})
const create = async (p: object) =>
  (await sql`select create_registration_order(${sql.json(p as never)}) o`)[0]!.o as any
const pay = async (o: any, ref = `pay_${randomUUID()}`, amount = o.total_amount_paise) =>
  (await sql`select settle_order(${o.id}, 'RAZORPAY', ${ref}, ${amount}) o`)[0]!.o as any
const handover = async (events: object[]) =>
  (await sql`select record_kit_handovers(${sql.json(events as never)}, null) r`)[0]!.r as any[]
const stock = async (size: string) => (await sql`select * from tshirt_reconciliation where size = ${size}`)[0] as any
const people = async (o: any) => (await sql`select * from participants where order_id = ${o.id} order by position`) as any[]
const orderRow = async (o: any) => (await sql`select * from registration_orders where id = ${o.id}`)[0] as any

test('simultaneous double click creates one order', async () => {
  const p = payload([runner()])
  const orders = await Promise.all(Array.from({ length: 10 }, () => create(p)))
  expect(new Set(orders.map((o) => o.id)).size).toBe(1)
  expect(orders.filter((o) => !o.replay)).toHaveLength(1)
  await expect(create({ ...p, payload_hash: 'other' })).rejects.toThrow('IDEMPOTENCY_KEY_REUSED')
})

test('burst: 150 group payments, each webhook delivered twice, no bib shared and no size oversold', async () => {
  await sql`update tshirt_inventory set total_ordered = 115, damaged_or_buffer = 15 where size = 'M'`
  await sql`update tshirt_inventory set total_ordered = 90, damaged_or_buffer = 0 where size = 'L'`
  // Orders are created while stock still looks fine; the race is at payment time.
  const orders = await Promise.all(Array.from({ length: 150 }, () =>
    create(payload([runner(), runner({ tshirt_size: 'L', category_code: '5K' }), runner({ tshirt_size: 'S' })]))))
  await Promise.all(orders.flatMap((o) => { const ref = `pay_${o.id}`; return [pay(o, ref), pay(o, ref)] }))

  const [c] = await sql`select count(*)::int total, count(bib_number)::int with_bib, count(distinct bib_number)::int bibs,
    count(*) filter (where state = 'CONFIRMED')::int confirmed from participants`
  expect(c).toEqual({ total: 450, with_bib: 450, bibs: 450, confirmed: 450 })
  const m = await stock('M'), l = await stock('L')
  expect([m.reserved_count, m.available, m.swap_required]).toEqual([100, 0, 50])
  expect([l.reserved_count, l.available, l.swap_required]).toEqual([90, 0, 60])
  expect((await sql`select count(*)::int c from payments`)[0]!.c).toBe(150)
  expect((await sql`select count(*)::int c from notifications`)[0]!.c).toBe(150)
  const [bad] = await sql`select count(*)::int c from participants p join bib_inventory b using (bib_number)
    where b.participant_id <> p.id or b.category_id <> p.category_id`
  expect(bad!.c).toBe(0)
})

test('bibs run out: payment still confirms, order is flagged, retry fixes it', async () => {
  await sql`update bib_inventory set status = 'BLOCKED' where bib_number like 'B%' and seq > 2`
  const [a, b] = await Promise.all([create(payload([runner(), runner()])), create(payload([runner(), runner()]))])
  await Promise.all([pay(a), pay(b)])
  const rows = [await orderRow(a), await orderRow(b)]
  expect(rows.map((r) => r.status)).toEqual(['CONFIRMED', 'CONFIRMED'])
  const flagged = rows.filter((r) => r.attention_reason)
  expect(flagged.length).toBeGreaterThan(0)
  await sql`update bib_inventory set status = 'AVAILABLE' where status = 'BLOCKED'`
  for (const f of flagged) await sql`select retry_bibs(${f.id})`
  expect((await sql`select count(distinct bib_number)::int c from participants`)[0]!.c).toBe(4)
  expect((await orderRow(flagged[0])).attention_reason).toBeNull()
})

test('one Aadhaar, one live registration: paid blocks, an abandoned checkout by the same payer gives way, late payment is handled', async () => {
  const r = runner({ full_name: 'Kavitha R' })
  const elsewhere = { payer: { name: 'X', phone: '9000000000', email: '' } }
  const first = await create(payload([r]))
  await expect(create(payload([{ ...r, full_name: 'Someone Else', category_code: '5K' }], elsewhere))).rejects.toThrow('AADHAAR_IN_PROGRESS')
  const second = await create(payload([r]))
  expect((await orderRow(first)).status).toBe('EXPIRED')
  await pay(second)
  await expect(create(payload([r]))).rejects.toThrow('DUPLICATE_AADHAAR')
  await expect(create(payload([{ ...r, category_code: '5K' }]))).rejects.toThrow('DUPLICATE_AADHAAR')
  await create(payload([runner({ full_name: 'Kavitha R' })])) // same name, birth date and mobile, another Aadhaar: a different person

  await pay(first) // the old checkout tab was still open
  expect((await people(first))[0]).toMatchObject({ state: 'DUPLICATE', bib_number: null })
  expect((await orderRow(first)).attention_reason).toContain('refund')
})

test('the database itself refuses a second live row with the same Aadhaar, and any row without one', async () => {
  const [a, b] = [await create(payload([runner()])), await create(payload([runner()]))]
  const [pa] = await people(a)
  await expect(sql`update participants set aadhaar_hash = ${pa.aadhaar_hash} where order_id = ${b.id}`).rejects.toThrow('participants_aadhaar_unique')
  const same = runner()
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => create(payload([same], { payer: { name: 'X', phone: `900000000${i}`, email: '' } }))))
  expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  await expect(create(payload([runner({ aadhaar_hash: '' })]))).rejects.toThrow('AADHAAR_REQUIRED')
  await expect(sql`delete from audit_logs where false`).resolves.toBeDefined()
  await sql`insert into audit_logs (actor, action) values ('a', 'X')`
  await expect(sql`delete from audit_logs`).rejects.toThrow('append-only')
})

test('editing: category moves the bib, size moves the reservation, the change is logged, bad edits are refused', async () => {
  const o = await create(payload([runner({ full_name: 'Old Name' }), runner()]))
  const edit = (id: string, p: object) => sql`select edit_participant(${id}, ${sql.json(p as never)}, 'admin')`
  const [unpaid] = await people(o)
  await expect(edit(unpaid.id, { category_code: '5K' })).rejects.toThrow('CATEGORY_CHANGE_UNPAID')
  await pay(o)
  const [p, other] = await people(o)
  const [m, l] = [await stock('M'), await stock('L')]
  await edit(p.id, { full_name: 'New Name', category_code: '5K', tshirt_size: 'L' })
  const [now] = await people(o)
  expect(now).toMatchObject({ full_name: 'New Name', bib_number: 'A0001', tshirt_size: 'L', tshirt_status: 'RESERVED' })
  expect((await sql`select status, participant_id from bib_inventory where bib_number = ${p.bib_number}`)[0]).toEqual({ status: 'AVAILABLE', participant_id: null })
  expect([(await stock('M')).reserved_count, (await stock('L')).reserved_count]).toEqual([m.reserved_count - 1, l.reserved_count + 1])
  const [log] = await sql`select * from audit_logs where entity_id = ${p.registration_no}`
  expect(log).toMatchObject({ actor: 'admin', detail: { full_name: ['Old Name', 'New Name'], category: ['10K', '5K'], tshirt_size: ['M', 'L'] } })
  await expect(edit(p.id, { aadhaar: 'c', aadhaar_hash: other.aadhaar_hash, aadhaar_last4: '0001' })).rejects.toThrow('DUPLICATE_AADHAAR')
  await expect(edit(p.id, { dob: '2015-01-01', category_code: '21K' })).rejects.toThrow('AGE_OR_CATEGORY_INVALID')
  await edit(p.id, { gender: now.gender }) // nothing changed, nothing logged
  expect((await sql`select count(*)::int n from audit_logs where entity_id = ${p.registration_no}`)[0]!.n).toBe(1)
})

test('bulk import: paid offline and free confirm at once, invoice waits', async () => {
  const [i] = await sql`insert into institutions (name, kind, contact_person, contact_phone) values ('School', 'SCHOOL', 'HM', '9876543210') returning id`
  const go = (method: string, ref = '') => sql`select import_bulk_order(${sql.json(payload([runner(), runner()], { order_type: 'INSTITUTION', payment_method: method, institution_id: i!.id }) as never)}, ${ref}, 'admin') o`.then((x) => x[0]!.o)
  const offline = await go('OFFLINE', 'RCPT1')
  expect([offline.status, offline.total_amount_paise]).toEqual(['CONFIRMED', 100000])
  expect((await people(offline))[0]).toMatchObject({ registration_source: 'bulk', institution_id: i!.id, bib_number: 'B0001' })
  await expect(go('OFFLINE', 'RCPT1')).rejects.toThrow('UTR_ALREADY_USED')
  const free = await go('FREE')
  expect([free.status, free.total_amount_paise]).toEqual(['CONFIRMED', 0])
  expect((await go('NEFT')).status).toBe('AWAITING_BANK_APPROVAL')
})

test('registration dates: closed outside them for the public, open for organisers', async () => {
  await sql`update event_settings set registration_opens = '2099-01-01'`
  await expect(create(payload([runner()]))).rejects.toThrow('REGISTRATION_CLOSED')
  await create(payload([runner()], { order_type: 'INSTITUTION', payment_method: 'NEFT' }))
  await sql`update event_settings set registration_opens = (now() at time zone 'Asia/Kolkata')::date, registration_closes = (now() at time zone 'Asia/Kolkata')::date`
  await create(payload([runner()]))
})

test('expired order paid late is still honoured', async () => {
  const o = await create(payload([runner()]))
  await sql`update registration_orders set status = 'EXPIRED' where id = ${o.id}`
  await sql`update participants set state = 'RELEASED' where order_id = ${o.id}`
  expect((await pay(o)).status).toBe('CONFIRMED')
  expect((await people(o))[0]!.bib_number).toBe('B0001')
})

test('wrong amount does not confirm; second payment is flagged for refund', async () => {
  const o = await create(payload([runner()]))
  expect((await pay(o, 'pay_low', 100)).status).toBe('PENDING_PAYMENT')
  expect((await pay(o)).status).toBe('CONFIRMED')
  await pay(o, 'pay_again')
  expect((await orderRow(o)).attention_reason).toContain('refund pay_again')
  expect((await people(o))).toHaveLength(1)
})

test('order checks: age, size stock, sold out', async () => {
  await expect(create(payload([runner({ dob: '2012-01-01', category_code: '21K' })]))).rejects.toThrow('AGE_OR_CATEGORY_INVALID')
  await sql`update tshirt_inventory set total_ordered = 1, damaged_or_buffer = 0 where size = 'XS'`
  await expect(create(payload([runner({ tshirt_size: 'XS' }), runner({ tshirt_size: 'XS' })]))).rejects.toThrow('TSHIRT_OUT_OF_STOCK')
  await sql`update bib_inventory set status = 'BLOCKED' where bib_number like 'C%'`
  await expect(create(payload([runner({ category_code: '21K' })]))).rejects.toThrow('CATEGORY_SOLD_OUT')
})

test('NEFT approval: exact amount, unique UTR, reject frees runners', async () => {
  const r = runner()
  const neft = (rs: Runner[]) => create(payload(rs, { order_type: 'INSTITUTION', payment_method: 'NEFT' }))
  const a = await neft([r]), b = await neft([runner()])
  expect(a.status).toBe('AWAITING_BANK_APPROVAL')
  const approve = (o: any, utr: string, amt = o.total_amount_paise) => sql`select approve_neft_order(${o.id}, ${utr}, ${amt}, 'admin')`
  await expect(approve(a, 'UTR1', 5)).rejects.toThrow('AMOUNT_MISMATCH')
  await approve(a, 'UTR1')
  await expect(approve(a, 'UTR2')).rejects.toThrow('ORDER_NOT_AWAITING_APPROVAL')
  await expect(approve(b, 'UTR1')).rejects.toThrow('UTR_ALREADY_USED')
  await sql`select reject_neft_order(${b.id}, 'no transfer', 'admin')`
  expect((await people(b))[0]!.state).toBe('RELEASED')
})

test('handover with swap keeps every stock column right', async () => {
  const o = await create(payload([runner({ tshirt_size: 'L' }), runner({ tshirt_size: 'L' })]))
  await pay(o)
  const [p1, p2] = await people(o)
  const before = { L: await stock('L'), XL: await stock('XL') }
  const ev = { client_event_id: randomUUID(), participant_id: p1.id, bib_handed: true, tshirt_size: 'XL', handed_over_at: new Date().toISOString() }
  expect((await handover([ev]))[0].outcome).toBe('APPLIED')
  expect((await handover([ev]))[0].outcome).toBe('REPLAY')
  // a second offline counter reports the same runner
  expect((await handover([{ ...ev, client_event_id: randomUUID() }]))[0].outcome).toBe('CONFLICT')

  let L = await stock('L'), XL = await stock('XL')
  expect([L.reserved_count, L.distributed_count, L.awaiting_pickup, L.net_swaps]).toEqual([2, 0, 1, -1])
  expect(L.available).toBe(before.L.available + 1)      // p1's L is free again
  expect([XL.distributed_count, XL.net_swaps]).toEqual([1, 1])
  expect(XL.available).toBe(before.XL.available - 1)

  await handover([{ client_event_id: randomUUID(), participant_id: p1.id, action: 'EXCHANGE', tshirt_size: 'L' }])
  L = await stock('L'); XL = await stock('XL')
  expect([L.distributed_count, XL.distributed_count, L.net_swaps]).toEqual([1, 0, 0])

  // bib and T-shirt counters are separate events
  await handover([{ client_event_id: randomUUID(), participant_id: p2.id, bib_handed: true }])
  await handover([{ client_event_id: randomUUID(), participant_id: p2.id, tshirt_size: 'L' }])
  expect((await people(o)).map((p) => [!!p.bib_collected_at, p.tshirt_status])).toEqual([[true, 'DISTRIBUTED'], [true, 'DISTRIBUTED']])
})

test('concurrent handovers, payments and stock edits do not deadlock', async () => {
  const sizes = ['S', 'M', 'L', 'XL']
  await sql`update tshirt_inventory set total_ordered = 60, damaged_or_buffer = 0 where size = 'M'`
  const orders = await Promise.all(Array.from({ length: 30 }, () => create(payload(sizes.map((s) => runner({ tshirt_size: s }))))))
  await Promise.all(orders.map((o) => pay(o)))
  const more = await Promise.all(Array.from({ length: 30 }, () => create(payload(sizes.map((s) => runner({ tshirt_size: s }))))))
  const all = (await sql`select id from participants where state = 'CONFIRMED'`) as any[]
  const batch = (i: number) => handover(all.filter((_, k) => k % 20 === i).reverse().map((p, k) => (
    { client_event_id: randomUUID(), participant_id: p.id, bib_handed: true, tshirt_size: sizes[k % 4] })))
  await Promise.all([
    ...Array.from({ length: 20 }, (_, i) => batch(i)),
    ...more.map((o) => pay(o)),
    ...[70, 80, 90].map((t) => sql`select set_tshirt_stock('M', ${t}, 0)`),
  ])
  const [t] = await sql`select sum(distributed_count)::int d, sum(fulfilled_count)::int f from tshirt_inventory`
  expect(t).toEqual({ d: 120, f: 120 })
  const [chk] = await sql`select sum(reserved_count)::int r from tshirt_inventory`
  const [p] = await sql`select count(*) filter (where tshirt_status <> 'SIZE_SWAP_REQUIRED')::int r from participants where state = 'CONFIRMED'`
  expect(chk!.r).toBe(p!.r)
})

test('vendor top-up serves flagged runners; agreed new size reserves stock', async () => {
  const [a, b] = [await create(payload([runner({ tshirt_size: 'XXL' })])), await create(payload([runner({ tshirt_size: 'XXL' })]))]
  await sql`update tshirt_inventory set total_ordered = 0, damaged_or_buffer = 0 where size = 'XXL'`
  await pay(a); await pay(b)
  expect((await stock('XXL')).swap_required).toBe(2)
  expect((await sql`select set_tshirt_stock('XXL', 1, 0) n`)[0]!.n).toBe(1)
  expect((await people(a))[0]!.tshirt_status).toBe('RESERVED') // first paid, first served
  const [pb] = await people(b)
  await sql`select resolve_size_swap(${pb.id}, 'XL')`
  expect((await people(b))[0]).toMatchObject({ tshirt_size: 'XL', tshirt_status: 'RESERVED' })
})

test('ledger counts registrations, sponsors and expenses', async () => {
  await pay(await create(payload([runner()]))) // Rs 500
  await sql`insert into expenses (entry_type, title, category, amount, payment_mode, payment_status, created_by) values
    ('INCOME','Title sponsor','SPONSOR',10000,'BANK_TRANSFER','PAID','a'), ('INCOME','Juice','SPONSOR',2000,'CASH','PENDING','a'),
    ('EXPENSE','Medals','MEDALS',4000.50,'UPI','PAID','a'), ('EXPENSE','Timing','TIMING_VENDOR',3000,'UPI','PENDING','a')`
  const [s] = await sql`select net_cash::float8 c, net_projected::float8 p from ledger_summary`
  expect(s).toEqual({ c: 6499.5, p: 5499.5 })
})
