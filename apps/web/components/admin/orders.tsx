'use client'
import { rupees, type OrderStatus } from '@marathon/shared'
import { useEffect, useState, type FormEvent } from 'react'
import { Labelled, Notice, Tag } from '../ui'
import { adminApi, useAction, useAdmin, when } from './session'

interface Order {
  id: string
  order_code: string
  status: OrderStatus
  payment_method: string
  payer_name: string
  payer_phone: string
  payer_email: string | null
  participant_count: number
  total_amount_paise: number
  attention_reason: string | null
  review_note: string | null
  created_at: string
  institution_name: string | null
  gstin: string | null
  whatsapp_status: 'SENT' | 'QUEUED' | 'FAILED' | null
  whatsapp_error: string | null
  payment_refs: string | null
}
const VIEWS = {
  neft: ['Bank transfers to check', 'No bank transfers are waiting.'],
  flagged: ['Need attention', 'No order needs attention.'],
  recent: ['All orders', 'No orders yet.'],
} as const
type View = keyof typeof VIEWS
const STATUS: Record<OrderStatus, [string, 'ok' | 'warn' | 'bad' | 'plain']> = {
  CONFIRMED: ['Confirmed', 'ok'], AWAITING_BANK_APPROVAL: ['Waiting for bank', 'warn'], PENDING_PAYMENT: ['Not paid', 'plain'],
  EXPIRED: ['Expired', 'plain'], REJECTED: ['Rejected', 'bad'],
}
const WHATSAPP = { SENT: 'sent', QUEUED: 'in queue', FAILED: 'failed' }

export function Orders() {
  const [view, setView] = useState<View>('neft')
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t) }, [text])
  const { data, error, reload } = useAdmin<{ orders: Order[] }>(`/orders?view=${view}&q=${encodeURIComponent(q)}`)
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <button key={v} aria-pressed={view === v} className={`btn-plain ${view === v ? 'border-ink! bg-ink! text-paper!' : ''}`} onClick={() => setView(v)}>{VIEWS[v][0]}</button>
        ))}
        <input className="field max-w-72" type="search" aria-label="Search orders" placeholder="Order, phone or name" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {data && !data.orders.length && <p className="panel">{q ? 'No order matches this search.' : VIEWS[view][1]}</p>}
      {data?.orders.map((o) => <OrderCard key={o.id} order={o} reload={reload} />)}
    </>
  )
}

function OrderCard({ order: o, reload }: { order: Order; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [note, setNote] = useState('')
  const [label, tone] = STATUS[o.status]
  const act = (path: string, describe: (r: { captured?: number; missing?: number }) => string) => () => void run(async () => {
    setNote(describe(await adminApi(`/orders/${o.id}/${path}`, { method: 'POST' })))
    await reload()
  })
  const button = (text: string, onClick: () => void) => <button className="btn-plain btn-small" disabled={busy} onClick={onClick}>{text}</button>

  return (
    <article className="panel mb-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex flex-wrap items-center gap-2 text-xl">{o.order_code} {o.institution_name ?? o.payer_name} <Tag tone={tone}>{label}</Tag></h3>
          <p>{o.payer_name}, <a className="text-link underline" href={`tel:+91${o.payer_phone}`}>{o.payer_phone}</a>{o.payer_email && `, ${o.payer_email}`}{o.gstin && `, GSTIN ${o.gstin}`}</p>
          <p className="text-muted">{when(o.created_at)}{o.payment_refs && `, payment ${o.payment_refs}`}{o.whatsapp_status && `, WhatsApp ${WHATSAPP[o.whatsapp_status]}`}</p>
        </div>
        <p className="text-right"><span className="block text-xl font-extrabold tabular-nums">{rupees(o.total_amount_paise)}</span>{o.participant_count} {o.participant_count === 1 ? 'runner' : 'runners'}</p>
      </div>
      {o.attention_reason && <Notice tone="warn">{o.attention_reason}</Notice>}
      {o.whatsapp_status === 'FAILED' && <Notice tone="warn">WhatsApp failed: {o.whatsapp_error}</Notice>}
      {o.review_note && <p className="mt-1">Reason: {o.review_note}</p>}
      {o.status === 'AWAITING_BANK_APPROVAL' && <NeftReview order={o} reload={reload} />}
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {o.payment_method === 'RAZORPAY' && o.status !== 'CONFIRMED' && button('Check payment with Razorpay',
          act('recheck-payment', (r) => (r.captured ? 'Payment found.' : 'Razorpay has no captured payment for this order.')))}
        {o.status === 'CONFIRMED' && button('Send pass again', act('resend-whatsapp', () => 'The pass is being sent again.'))}
        {o.attention_reason?.includes('Bibs ran out') && button('Retry bibs',
          act('retry-bibs', (r) => (r.missing ? `${r.missing} runners still have no bib. Add more bibs first.` : 'All bibs are assigned.')))}
        {o.attention_reason && button('Mark as handled', act('clear-flag', () => 'Marked as handled.'))}
      </div>
      {note && <p role="status" className="mt-2 font-semibold">{note}</p>}
      {error && <Notice tone="bad">{error}</Notice>}
    </article>
  )
}

function NeftReview({ order: o, reload }: { order: Order; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [rejecting, setRejecting] = useState(false)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      if (rejecting) await adminApi(`/orders/${o.id}/reject-neft`, { body: { note: f.get('note') } })
      else await adminApi(`/orders/${o.id}/approve-neft`, { body: { utr: f.get('utr'), amount_paise: Math.round(Number(f.get('amount')) * 100) } })
      await reload()
    })
  }
  return (
    <form onSubmit={submit} className="mt-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-end gap-3">
        {rejecting ? (
          <div className="min-w-64 flex-1"><Labelled label="Reason (the institution will see this)"><input name="note" className="field" required minLength={3} /></Labelled></div>
        ) : (
          <>
            <Labelled label="UTR from the bank statement"><input name="utr" className="field uppercase" required minLength={8} maxLength={30} autoComplete="off" /></Labelled>
            <Labelled label="Amount received (₹)"><input name="amount" type="number" step="0.01" min="1" className="field" required /></Labelled>
          </>
        )}
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : rejecting ? 'Reject order' : 'Approve and assign bibs'}</button>
        <button type="button" className="btn-plain" onClick={() => setRejecting(!rejecting)}>{rejecting ? 'Back' : 'Reject…'}</button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </form>
  )
}
