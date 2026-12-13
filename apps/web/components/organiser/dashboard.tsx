'use client'
import { useRef, useState } from 'react'
import { Notice } from '../ui'
import type { Tab } from './app'
import { day, inr, useOrg } from './session'

interface Bar { label: string; n: number; places?: number }
interface Data {
  totals: { confirmed: number; pending: number; bulk: number; kits: number; size_swaps: number; low_sizes: string[] }
  categories: Bar[]; genders: Bar[]; sizes: Bar[]
  days: { day: string; n: number }[]
  money: null | {
    collected: number; invoices_due: number; unfinished: number; invoices: number; flagged: number; whatsapp_failed: number; volunteers_waiting: number
    ledger: { net_cash: number }
  }
}
const num = (n: number) => n.toLocaleString('en-IN')

export function Dashboard({ go }: { go: (t: Tab) => void }) {
  const { data, error } = useOrg<Data>('/dashboard')
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const { totals: t, money: m } = data
  const tiles: [string, string][] = [
    ['Paid registrations', num(t.confirmed)], ['Kits collected', num(t.kits)],
    ...(m ? [['Payments collected', inr(m.collected / 100)], ['Invoices pending', inr(m.invoices_due / 100)]] as [string, string][] : [['From institutions', num(t.bulk)]] as [string, string][]),
  ]
  const todo = !m ? [] : ([
    [m.invoices, 'Bank transfers to check', 'Orders'], [m.flagged, 'Orders that need attention', 'Orders'],
    [m.whatsapp_failed, 'WhatsApp passes not delivered', 'Orders'], [t.size_swaps, 'People who need another T-shirt size', 'T-shirts'],
    [t.low_sizes.length, `T-shirt sizes running low (${t.low_sizes.join(', ')})`, 'T-shirts'], [m.volunteers_waiting, 'Scanner volunteers to approve', 'People'],
  ] as [number, string, Tab][]).filter(([n]) => n > 0)

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(([label, value]) => <div key={label} className="flex flex-col-reverse justify-end border-l-4 border-track py-1 pl-3"><dt className="text-sm text-muted">{label}</dt><dd className="figure text-4xl">{value}</dd></div>)}
      </dl>
      {m && <p className="text-sm text-muted">{num(t.pending)} more people started but have not paid. Online checkouts not finished: {inr(m.unfinished / 100)}. {num(t.bulk)} paid registrations came from institutions. Net balance after expenses: {inr(m.ledger.net_cash)}.</p>}
      {todo.length > 0 && (
        <section>
          <h2 className="mb-2 text-2xl">To do</h2>
          <ul className="panel divide-y divide-line py-0">
            {todo.map(([n, text, tab]) => (
              <li key={text} className="flex items-center justify-between gap-3 py-2">
                <span>{text}: <strong className="tabular-nums">{n}</strong></span>
                <button className="btn-plain btn-small shrink-0 whitespace-nowrap" onClick={() => go(tab)}>Open {tab}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <PerDay days={data.days} />
      <div className="grid gap-4 md:grid-cols-3">
        <Bars title="By category" rows={data.categories} />
        <Bars title="By gender" rows={data.genders} />
        <Bars title="By T-shirt size" rows={data.sizes} />
      </div>
      <p className="text-sm text-muted">All charts count paid registrations.</p>
    </div>
  )
}

/** One series, so one colour and a number at each bar's tip; no legend and no axis needed. */
function Bars({ title, rows }: { title: string; rows: Bar[] }) {
  const max = Math.max(1, ...rows.map((r) => r.n)), total = rows.reduce((n, r) => n + r.n, 0)
  return (
    <section className="panel">
      <h2 className="mb-3 text-2xl">{title}</h2>
      {rows.length ? (
        <table className="w-full">
          <tbody>
            {rows.map((r) => {
              const share = total ? Math.round((r.n / total) * 100) : 0
              return (
                <tr key={r.label} title={`${r.label}: ${num(r.n)} (${share}%)${r.places ? `, ${num(r.places - r.n)} places left` : ''}`}>
                  <th className="w-px py-1 pr-3 text-left font-semibold whitespace-nowrap">{r.label}</th>
                  <td><div className="flex items-center gap-2">
                    <div className="h-4 rounded-r bg-track" style={{ width: `${(r.n / max) * 70}%` }} />
                    <span className="tabular-nums">{num(r.n)}</span>
                    {r.places !== undefined && <span className="text-sm whitespace-nowrap text-muted">of {num(r.places)}</span>}
                  </div></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : <p>Nobody yet.</p>}
    </section>
  )
}

/** The next clean axis top: 1, 2 or 5 times a power of ten. Never below 4, so the ticks stay whole numbers. */
function niceMax(n: number) {
  if (n <= 10) return n <= 4 ? 4 : 10
  const p = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 5, 10].map((k) => k * p).find((v) => v >= n)!
}

function PerDay({ days: given }: { days: Data['days'] }) {
  // In the first days there are few bars, so show at least two weeks.
  const first = Date.parse(given[0]!.day), missing = Math.max(0, 14 - given.length)
  const days = [...Array.from({ length: missing }, (_, i) => ({ day: new Date(first - (missing - i) * 864e5).toISOString().slice(0, 10), n: 0 })), ...given]
  const [at, setAt] = useState<number | null>(null)
  const plot = useRef<HTMLDivElement>(null)
  const top = niceMax(Math.max(...days.map((d) => d.n))), ticks = [top, top / 2, 0]
  const move = (x: number) => {
    const box = plot.current!.getBoundingClientRect()
    setAt(Math.min(days.length - 1, Math.max(0, Math.floor(((x - box.left) / box.width) * days.length))))
  }
  const shown = at === null ? null : days[at]!
  return (
    <section className="panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-2xl">Registrations per day</h2>
        <p className="text-sm text-muted" aria-live="polite">{shown ? <><strong className="text-ink">{shown.n}</strong> on {day(shown.day, true)}</> : `${day(days[0]!.day)} to ${day(days.at(-1)!.day)}. Point at a day for its number.`}</p>
      </div>
      <div className="mt-4 grid grid-cols-[auto_1fr] gap-x-2 text-xs text-muted" aria-hidden="true">
        <div className="relative h-44 w-9 tabular-nums">{ticks.map((v) => <span key={v} className="absolute right-0 leading-none" style={{ bottom: `${(v / top) * 100}%`, transform: 'translateY(50%)' }}>{num(v)}</span>)}</div>
        <div ref={plot} className="relative flex h-44 touch-pan-y items-end" onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)}>
          {ticks.map((v) => <span key={v} className="pointer-events-none absolute inset-x-0 border-t border-line" style={{ bottom: `${(v / top) * 100}%` }} />)}
          {days.map((d, i) => (
            <div key={d.day} className="relative flex h-full flex-1 items-end justify-center px-px">
              <div className={`w-full max-w-6 rounded-t bg-track ${at !== null && at !== i ? 'opacity-45' : ''}`} style={{ height: `${(d.n / top) * 100}%` }} />
            </div>
          ))}
        </div>
        <span />
        <div className="flex justify-between pt-1.5"><span>{day(days[0]!.day)}</span><span>{day(days.at(-1)!.day)}</span></div>
      </div>
      <details className="mt-3"><summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold text-link">Show as a table</summary>
        <div className="max-h-72 overflow-auto"><table className="w-full max-w-sm"><thead><tr className="border-b border-ink text-left"><th>Day</th><th className="text-right">Registrations</th></tr></thead>
          <tbody>{[...days].reverse().map((d) => <tr key={d.day} className="border-b border-line"><td className="py-1">{day(d.day, true)}</td><td className="text-right tabular-nums">{d.n}</td></tr>)}</tbody></table></div>
      </details>
    </section>
  )
}
