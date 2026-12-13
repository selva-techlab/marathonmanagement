'use client'
import type { Size } from '@marathon/shared'
import { useState, type FormEvent } from 'react'
import { Notice, Tag } from '../ui'
import { orgApi, useAction, useOrg, when } from './session'

interface Row {
  size: Size
  total_ordered: number
  damaged_or_buffer: number
  reserved_count: number
  distributed_count: number
  awaiting_pickup: number
  net_swaps: number
  physical_remaining: number
  available: number
  demand: number
  is_low: boolean
}
interface Swap { id: string; full_name: string; bib_number: string | null; tshirt_size: Size; payer_phone: string }
interface Conflict {
  id: string; handed_over_at: string; requested_size: Size | null; recorded_size: Size | null
  full_name: string; bib_number: string | null; volunteer: string | null
}

type Column = Exclude<keyof Row, 'size' | 'is_low'>
/** Stock, demand, issued, balance; then what explains them. */
const COLUMNS: [Column, string, 'signed'?][] = [
  ['total_ordered', 'Stock'], ['demand', 'Registered demand'], ['distributed_count', 'Issued'], ['available', 'Balance'],
  ['damaged_or_buffer', 'Damaged or held'], ['physical_remaining', 'On the shelf'], ['awaiting_pickup', 'Still to collect'], ['net_swaps', 'Net swaps', 'signed'],
]
const show = (n: number, signed?: string) => (n < 0 ? `−${-n}` : signed && n > 0 ? `+${n}` : String(n))

function status(r: Row): [string, 'ok' | 'warn' | 'bad'] {
  if (r.physical_remaining < 0) return ['Recount: more given than received', 'bad']
  if (r.available < 0) return [`Short by ${-r.available}`, 'bad']
  if (r.available === 0) return ['None spare', 'bad']
  return r.is_low ? ['Low stock', 'warn'] : ['OK', 'ok']
}

export function Stock() {
  const { data, error, reload } = useOrg<{ sizes: Row[]; swaps: Swap[]; conflicts: Conflict[]; threshold: number }>('/stock')
  const [editing, setEditing] = useState<Size | null>(null)
  const [note, setNote] = useState('')
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const low = data.sizes.filter((r) => r.is_low)

  return (
    <div className="space-y-6">
      {note && <Notice tone="ok">{note}</Notice>}
      {low.length > 0 && <Notice tone="warn"><strong>Low stock:</strong> {low.map((r) => `${r.size} (${show(r.available)} left)`).join(', ')}.</Notice>}
      <section className="panel overflow-x-auto">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-2xl">T-shirt stock</h2>
          <button className="btn-plain btn-small" onClick={() => void reload()}>Refresh</button>
        </div>
        <table className="w-full min-w-[60rem] tabular-nums">
          <thead className="border-b border-ink align-bottom">
            <tr><th className="py-2 text-left">Size</th>{COLUMNS.map(([k, label]) => <th key={k} className="px-2 text-right">{label}</th>)}<th className="px-2 text-left">Status</th><th /></tr>
          </thead>
          <tbody>
            {data.sizes.map((r) => {
              if (editing === r.size) return (
                <EditRow key={r.size} row={r} onDone={(text) => { setEditing(null); if (text) { setNote(text); void reload() } }} />
              )
              const [text, tone] = status(r)
              return (
                <tr key={r.size} className="border-b border-line">
                  <th className="py-2 text-left">{r.size}</th>
                  {COLUMNS.map(([k, , signed]) => <td key={k} className={`px-2 text-right ${k === 'available' || (k === 'net_swaps' && r[k]) ? 'font-bold' : ''}`}>{show(r[k], signed)}</td>)}
                  <td className="px-2"><Tag tone={tone}>{text}</Tag></td>
                  <td className="text-right"><button className="btn-plain btn-small" aria-label={`Edit ${r.size} stock`} onClick={() => { setNote(''); setEditing(r.size) }}>Edit</button></td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="font-bold"><th className="py-2 text-left">Total</th>
              {COLUMNS.map(([k, , signed]) => <td key={k} className="px-2 text-right">{show(data.sizes.reduce((n, r) => n + r[k], 0), signed)}</td>)}<td /><td /></tr>
          </tfoot>
        </table>
        <p className="mt-3 text-sm text-muted">Balance is what can still be promised: the stock, less damaged ones, less one for everybody who registered. Net swaps +3 means three more of this size were issued than its runners registered for.</p>
        <Threshold value={data.threshold} reload={reload} />
      </section>

      <section className="panel">
        <h2 className="text-2xl">Runners who need another size</h2>
        {data.swaps.length ? (
          <>
            <p className="mb-2">They paid just as their size ran out. Receive more stock above to serve them automatically, or call them and agree on another size.</p>
            <ul className="divide-y divide-line">{data.swaps.map((s) => <SwapRow key={s.id} swap={s} sizes={data.sizes} reload={reload} />)}</ul>
          </>
        ) : <p className="mt-1">Nobody is waiting.</p>}
      </section>

      <section className="panel">
        <h2 className="text-2xl">Handover conflicts</h2>
        {data.conflicts.length ? (
          <>
            <p className="mb-2">Two counters recorded the same runner, usually while offline. Only the first was counted. If a second T-shirt really left the counter, add it to “Damaged or held”.</p>
            <ul className="divide-y divide-line">
              {data.conflicts.map((c) => (
                <li key={c.id} className="py-2"><strong>{c.bib_number} {c.full_name}</strong>: {c.volunteer ?? 'a volunteer'} reported {c.requested_size ? `size ${c.requested_size}` : 'a bib'} on {when(c.handed_over_at)}. On record: {c.recorded_size ? `size ${c.recorded_size}` : 'bib only'}.</li>
              ))}
            </ul>
          </>
        ) : <p className="mt-1">None.</p>}
      </section>
    </div>
  )
}

function Threshold({ value, reload }: { value: number; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const threshold = Number(new FormData(e.currentTarget).get('threshold'))
    void run(async () => { await orgApi('/stock-threshold', { method: 'PUT', body: { threshold } }); await reload() })
  }
  return (
    <form onSubmit={submit} className="mt-4 flex flex-wrap items-center gap-3">
      <label className="flex flex-wrap items-center gap-2">Warn when the balance of a size falls below <input name="threshold" type="number" min="0" className="field w-24" defaultValue={value} required /></label>
      <button className="btn-plain btn-small" disabled={busy}>Save</button>
      {error && <Notice tone="bad">{error}</Notice>}
    </form>
  )
}

function EditRow({ row, onDone }: { row: Row; onDone: (message?: string) => void }) {
  const { busy, error, run } = useAction()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      const body = { total_ordered: Number(f.get('total')), damaged_or_buffer: Number(f.get('damaged')) }
      const { newly_reserved: n } = await orgApi<{ newly_reserved: number }>(`/stock/${encodeURIComponent(row.size)}`, { method: 'PUT', body })
      onDone(`${row.size} stock saved.${n ? ` ${n} waiting ${n === 1 ? 'runner now has' : 'runners now have'} a T-shirt.` : ''}`)
    })
  }
  return (
    <tr className="border-b border-line bg-paper">
      <th className="py-2 pl-2 text-left">{row.size}</th>
      <td colSpan={COLUMNS.length + 2} className="p-2">
        <form onSubmit={submit} className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">Stock received <input name="total" type="number" min="0" className="field w-28" defaultValue={row.total_ordered} required autoFocus /></label>
          <label className="flex items-center gap-2 whitespace-nowrap">Damaged or held <input name="damaged" type="number" min="0" className="field w-28" defaultValue={row.damaged_or_buffer} required /></label>
          <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn-plain" onClick={() => onDone()}>Cancel</button>
        </form>
        {error && <Notice tone="bad">{error}</Notice>}
      </td>
    </tr>
  )
}

function SwapRow({ swap: s, sizes, reload }: { swap: Swap; sizes: Row[]; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [size, setSize] = useState('')
  const reserve = () => void run(async () => {
    await orgApi(`/participants/${s.id}/size`, { body: { size } })
    await reload()
  })
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-56 flex-1"><strong>{s.bib_number} {s.full_name}</strong>, wanted {s.tshirt_size}. <a className="text-link underline" href={`tel:+91${s.payer_phone}`}>{s.payer_phone}</a></p>
        <select className="field max-w-44" aria-label={`New size for ${s.full_name}`} value={size} onChange={(e) => setSize(e.target.value)}>
          <option value="">New size</option>
          {sizes.map((x) => {
            const spare = Math.max(0, x.available)
            return <option key={x.size} value={x.size} disabled={!spare}>{x.size} ({spare} left)</option>
          })}
        </select>
        <button className="btn" disabled={busy || !size} onClick={reserve}>Reserve</button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </li>
  )
}
