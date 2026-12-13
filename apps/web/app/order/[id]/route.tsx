/** @jsxImportSource preact */
import { rupees, type OrderStatus } from '@marathon/shared'
import { API_URL, Hero, htmlPage, longDate, Message } from '@/lite/html'

interface Order {
  id: string; order_code: string; status: OrderStatus; payer_name: string; created_at: string; total_amount_paise: number
  participant_count: number; event_name: string; event_date: string; pass_token: string | null; review_note: string | null
  institution_name: string | null; gstin: string | null; address: string | null; bank_details: Record<string, string> | null
  lines: { code: string; title: string; fee_paise: number; runners: number }[]
}
const BANK: [string, string][] = [['account_name', 'Account name'], ['account_number', 'Account number'], ['ifsc', 'IFSC'], ['bank', 'Bank']]

/** Order status and NEFT invoice. Needs no JavaScript; while waiting, it reloads itself. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const tries = Number(new URL(req.url).searchParams.get('n')) || 0
  const res = await fetch(`${API_URL}/orders/${encodeURIComponent(id)}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (res?.status === 404) return htmlPage(<Message title="Order not found" text="Check the link and open it again." />, { title: 'Order not found', status: 404, cache: 'no-store' })
  if (!res?.ok) return htmlPage(
    <Message title="Checking your order" text="Our server did not reply. This page will try again by itself." />,
    { title: 'Checking your order', status: 503, cache: 'no-store', refresh: '8' })

  const o = (await res.json()) as Order
  if (o.pass_token) return new Response(null, { status: 303, headers: { location: `/pass/${o.pass_token}`, 'cache-control': 'no-store' } })

  const waiting = o.status === 'PENDING_PAYMENT' && tries < 20
  const heading = {
    PENDING_PAYMENT: 'Confirming your payment', AWAITING_BANK_APPROVAL: 'Invoice for bank transfer',
    REJECTED: 'Registration not approved', EXPIRED: 'This order has expired', CONFIRMED: 'Order confirmed',
  }[o.status]

  return htmlPage(
    <>
      <Hero title={heading}><p class="mt-1 text-lg">Order {o.order_code}</p></Hero>
      <main class="mx-auto max-w-xl px-4 py-6">
        {o.status === 'PENDING_PAYMENT' && <>
          <p class="mb-3 text-lg">{waiting ? 'This usually takes a few seconds. The page reloads by itself.' : 'The payment has not reached us yet.'}</p>
          <p class="mb-4">If money was debited, do not pay again. Your pass will come on WhatsApp as soon as the bank confirms, or contact the organisers with order number <strong>{o.order_code}</strong>.</p>
          <a class="btn-plain" href={`/order/${o.id}`}>Check again</a>
          <p class="mt-6">Did not pay? <a class="font-semibold text-link underline" href="/">Go back to the form</a>.</p>
        </>}
        {o.status === 'EXPIRED' && <p class="mb-4">It was not paid in time. <a class="font-semibold text-link underline" href="/">Register again</a>. If you did pay, the order is confirmed automatically when the payment reaches us.</p>}
        {o.status === 'REJECTED' && <p class="mb-4">The organisers wrote: “{o.review_note}”</p>}
        {o.status === 'AWAITING_BANK_APPROVAL' && <>
          <p class="mb-4">Transfer the exact amount and write <strong>{o.order_code}</strong> in the remarks. After the organisers see it in the bank, bibs are assigned and the pass goes to your WhatsApp.</p>
          <dl class="panel mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
            <dt class="text-muted">Amount</dt><dd class="figure text-3xl">{rupees(o.total_amount_paise)}</dd>
            {BANK.filter(([k]) => o.bank_details?.[k]).map(([k, label]) => <><dt class="text-muted">{label}</dt><dd class="font-semibold break-words">{o.bank_details![k]}</dd></>)}
            <dt class="text-muted">Remarks</dt><dd class="font-semibold">{o.order_code}</dd>
          </dl>
        </>}
        <section class="panel">
          <h2 class="mb-2 text-2xl">{o.event_name}, {longDate(o.event_date)}</h2>
          <p class="mb-3">{o.institution_name && <><strong>{o.institution_name}</strong><br /></>}{o.address && <>{o.address}<br /></>}
            {o.gstin && <>GSTIN {o.gstin}<br /></>}{o.payer_name}<br />{new Date(o.created_at).toLocaleDateString('en-IN', { dateStyle: 'long', timeZone: 'Asia/Kolkata' })}</p>
          <table class="w-full tabular-nums">
            <thead><tr class="border-b border-ink text-left"><th class="py-1">Category</th><th class="text-right">Runners</th><th class="text-right">Fee</th><th class="text-right">Amount</th></tr></thead>
            <tbody>{o.lines.map((l) => <tr key={l.code} class="border-b border-line"><td class="py-1.5">{l.code}</td><td class="text-right">{l.runners}</td><td class="text-right">{rupees(l.fee_paise)}</td><td class="text-right">{rupees(l.fee_paise * l.runners)}</td></tr>)}</tbody>
            <tfoot><tr class="font-bold"><td class="py-2">Total</td><td class="text-right">{o.participant_count}</td><td /><td class="text-right">{rupees(o.total_amount_paise)}</td></tr></tfoot>
          </table>
        </section>
        {o.status === 'AWAITING_BANK_APPROVAL' && <p class="mt-4 print:hidden">Save this page link, or print it from your browser’s menu for your accounts team.</p>}
      </main>
    </>,
    { title: `${heading}: ${o.order_code}`, cache: 'no-store', refresh: waiting ? `${tries < 5 ? 4 : 10};url=/order/${o.id}?n=${tries + 1}` : undefined })
}
