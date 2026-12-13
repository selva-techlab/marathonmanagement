'use client'
import { EXPENSE_CATEGORIES, PAYMENT_MODES } from '@marathon/shared'
import { useRef, useState, type FormEvent } from 'react'
import { Labelled, Notice, Tag } from '../ui'
import { download, inr, orgApi, queryString, shrinkPhoto, uploadFile, useAction, useOrg, useSettled } from './session'

interface Entry {
  id: string
  entry_type: 'EXPENSE' | 'INCOME'
  title: string
  category: string
  vendor_name: string
  paid_by: string
  amount: number
  payment_mode: string
  payment_status: 'PENDING' | 'PAID'
  receipt_image_url: string | null
  entry_date: string
}
type Summary = Record<'registration_income' | 'sponsor_received' | 'sponsor_pledged' | 'expenses_paid' | 'expenses_pending' | 'net_cash' | 'net_projected', number>

const options = (o: Record<string, string>) => Object.entries(o).map(([v, l]) => <option key={v} value={v}>{l}</option>)

const noFilters = { category: '', from: '', to: '', q: '' }

export function Ledger() {
  const [filters, setFilters] = useState(noFilters)
  const query = queryString(useSettled(filters))
  const { data, error, reload } = useOrg<{ entries: Entry[]; summary: Summary }>(`/expenses?${query}`)
  const exporting = useAction()
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const s = data.summary
  const sum = (type: Entry['entry_type']) => data.entries.reduce((n, e) => n + (e.entry_type === type ? e.amount : 0), 0)
  const filtered = Object.values(filters).some(Boolean)
  const set = (patch: Partial<typeof noFilters>) => setFilters({ ...filters, ...patch })
  const net = (n: number) => (n < 0 ? 'deficit' : 'surplus')
  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <section className="panel">
          <h2 className="mb-1 text-2xl">Income and expenses</h2>
          <dl>
            <Line label="Registration income" value={s.registration_income} />
            <Line label="Sponsors, received" value={s.sponsor_received} />
            <Line label="Expenses, paid" value={-s.expenses_paid} />
            <Line label={'Net balance'} value={s.net_cash} total />
          </dl>
        </section>
        <section className="panel">
          <h2 className="mb-1 text-2xl">After everything is settled</h2>
          <dl>
            <Line label={'Net balance'} value={s.net_cash} />
            <Line label="Sponsors, promised" value={s.sponsor_pledged} />
            <Line label="Expenses, unpaid" value={-s.expenses_pending} />
            <Line label={`Projected ${net(s.net_projected)}`} value={s.net_projected} total />
          </dl>
        </section>
      </div>
      <EntryForm reload={reload} />
      <section className="panel overflow-x-auto">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="mr-auto text-2xl">Entries</h2>
          <button className="btn-plain btn-small" disabled={exporting.busy} onClick={() => void exporting.run(() => download(`/export/expenses.xlsx?${query}`, 'expenses.xlsx'))}>Download Excel</button>
        </div>
        {exporting.error && <Notice tone="bad">{exporting.error}</Notice>}
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Labelled label="Search"><input type="search" className="field" placeholder="Description, vendor, paid by" value={filters.q} onChange={(e) => set({ q: e.target.value })} /></Labelled>
          <Labelled label="Category"><select className="field" value={filters.category} onChange={(e) => set({ category: e.target.value })}><option value="">All</option>{options(EXPENSE_CATEGORIES)}<option value="SPONSOR">Sponsor money</option></select></Labelled>
          <Labelled label="From"><input type="date" className="field" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></Labelled>
          <Labelled label="To"><input type="date" className="field" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></Labelled>
        </div>
        <p className="mb-2">Expenses{filtered && ' matching the filters'}: <strong className="tabular-nums">{inr(sum('EXPENSE'))}</strong>{sum('INCOME') > 0 && <>. Sponsor money: <strong className="tabular-nums">{inr(sum('INCOME'))}</strong></>}</p>
        {data.entries.length ? (
          <table className="w-full min-w-[48rem]">
            <thead>
              <tr className="border-b border-ink text-left"><th className="py-2">Date</th><th>Description</th><th>Vendor or sponsor</th><th>Paid by</th><th className="text-right">Amount</th><th className="pl-4">Status</th><th /></tr>
            </thead>
            <tbody>{data.entries.map((e) => <EntryRow key={e.id} entry={e} reload={reload} />)}</tbody>
          </table>
        ) : <p>{filtered ? 'Nothing matches the filters.' : 'No entries yet. Add the first expense or sponsor above.'}</p>}
      </section>
    </div>
  )
}

const Line = ({ label, value, total }: { label: string; value: number; total?: boolean }) => (
  <div className={`flex justify-between gap-4 py-1.5 ${total ? 'border-t border-ink text-lg font-extrabold' : ''}`}>
    <dt>{label}</dt><dd className="tabular-nums">{inr(value)}</dd>
  </div>
)

function EntryForm({ reload }: { reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [type, setType] = useState<Entry['entry_type']>('EXPENSE')
  const form = useRef<HTMLFormElement>(null)
  const income = type === 'INCOME'
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) // YYYY-MM-DD

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      const file = f.get('receipt') as File
      const receipt_image_url = file?.size ? await uploadFile('/receipts', await shrinkPhoto(file, 1600), 5) : null
      await orgApi('/expenses', {
        body: {
          entry_type: type, receipt_image_url,
          title: f.get('title'), vendor_name: f.get('vendor_name'), paid_by: f.get('paid_by') ?? '', amount: Number(f.get('amount')), entry_date: f.get('entry_date'),
          category: income ? 'SPONSOR' : f.get('category'), payment_mode: f.get('payment_mode'), payment_status: f.get('paid') ? 'PAID' : 'PENDING',
        },
      })
      form.current?.reset()
      await reload()
    })
  }
  return (
    <form ref={form} onSubmit={submit} className="panel">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-2xl">Add entry</h2>
        {([['EXPENSE', 'Expense'], ['INCOME', 'Sponsor money']] as const).map(([v, label]) => (
          <button key={v} type="button" aria-pressed={type === v} className={`btn-plain btn-small ${type === v ? 'border-ink! bg-ink! text-paper!' : ''}`} onClick={() => setType(v)}>{label}</button>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Labelled label="Description"><input name="title" className="field" required maxLength={200} /></Labelled>
        {!income && <Labelled label="Category"><select name="category" className="field" required>{options(EXPENSE_CATEGORIES)}</select></Labelled>}
        <Labelled label={income ? 'Sponsor' : 'Vendor'}><input name="vendor_name" className="field" maxLength={200} required={income} /></Labelled>
        <Labelled label="Amount (₹)"><input name="amount" type="number" min="1" step="0.01" className="field" required /></Labelled>
        <Labelled label="Date"><input name="entry_date" type="date" className="field" required defaultValue={today} /></Labelled>
        {!income && <Labelled label="Paid by"><input name="paid_by" className="field" maxLength={100} placeholder="Who paid" /></Labelled>}
        <Labelled label="Payment mode"><select name="payment_mode" className="field">{options(PAYMENT_MODES)}</select></Labelled>
        <Labelled label="Receipt (photo or PDF)"><input name="receipt" type="file" className="field py-2.5" accept="image/jpeg,image/png,image/webp,application/pdf" /></Labelled>
        <label key={String(income)} className="flex min-h-12 items-center gap-2 self-end"><input name="paid" type="checkbox" className="size-5" defaultChecked={!income} />{income ? 'Money received' : 'Already paid'}</label>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <button className="btn mt-4" disabled={busy}>{busy ? 'Saving…' : income ? 'Add sponsor money' : 'Add expense'}</button>
    </form>
  )
}

function EntryRow({ entry: e, reload }: { entry: Entry; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const income = e.entry_type === 'INCOME'
  const paid = e.payment_status === 'PAID'

  const openReceipt = async () => {
    const tab = window.open('', '_blank') // opened inside the click, or the browser blocks it
    const ok = await run(async () => {
      const { url } = await orgApi<{ url: string }>(`/expenses/${e.id}/receipt`)
      if (tab) tab.location.href = url
    })
    if (!ok) tab?.close()
  }
  const togglePaid = () => void run(async () => {
    await orgApi(`/expenses/${e.id}`, { method: 'PATCH', body: { payment_status: paid ? 'PENDING' : 'PAID' } })
    await reload()
  })
  const remove = () => {
    if (!confirm(`Delete “${e.title}” (${inr(e.amount)}) and its receipt?`)) return
    void run(async () => { await orgApi(`/expenses/${e.id}`, { method: 'DELETE' }); await reload() })
  }
  const link = 'min-h-10 px-2 font-semibold text-link underline disabled:opacity-60'
  return (
    <tr className="border-b border-line align-top">
      <td className="py-2 pr-3 whitespace-nowrap">{new Date(`${e.entry_date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</td>
      <td className="py-2 pr-3">{e.title}<span className="block text-sm text-muted">{income ? 'Sponsor' : EXPENSE_CATEGORIES[e.category]}</span>
        {error && <span role="alert" className="block text-sm font-semibold text-alarm">{error}</span>}</td>
      <td className="py-2 pr-3">{e.vendor_name}</td>
      <td className="py-2 pr-3">{e.paid_by}<span className="block text-sm text-muted">{PAYMENT_MODES[e.payment_mode]}</span></td>
      <td className="py-2 text-right font-bold whitespace-nowrap tabular-nums">{income ? '+' : '−'}{inr(e.amount)}</td>
      <td className="py-2 pl-4"><Tag tone={paid ? 'ok' : 'warn'}>{income ? (paid ? 'Received' : 'Promised') : paid ? 'Paid' : 'Unpaid'}</Tag></td>
      <td className="text-right whitespace-nowrap">
        {e.receipt_image_url && <button className={link} disabled={busy} onClick={() => void openReceipt()}>Receipt</button>}
        <button className={link} disabled={busy} onClick={togglePaid}>{paid ? 'Undo' : income ? 'Mark received' : 'Mark paid'}</button>
        <button className={link} disabled={busy} onClick={remove}>Delete</button>
      </td>
    </tr>
  )
}
