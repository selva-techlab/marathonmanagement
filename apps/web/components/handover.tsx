'use client'
import { type ExpoRunner, type HandoverEvent, type Size } from '@marathon/shared'
import { useState } from 'react'
import { recordHandovers, type StockRow } from '@/lib/expo-db'
import { Notice, Tag } from './ui'

/** What this counter gives out. */
export type Duty = { bib: boolean; shirt: boolean }
interface Choice { on: boolean; size: Size | ''; exchange: boolean }

const GENDER = { M: 'male', F: 'female', O: 'other' }
const kits = (n: number) => `${n} ${n === 1 ? 'kit' : 'kits'}`

/** Everyone on the scanned pass, ticked and ready to hand over together. */
export function Handover({ runners, duty, stock, onGroup, onClose }: {
  runners: ExpoRunner[]; duty: Duty; stock: StockRow[]; onGroup: () => void; onClose: (done?: string) => void
}) {
  const due = (r: ExpoRunner) => ({
    bib: duty.bib && !r.bib_collected_at && !!r.bib_number,
    shirt: duty.shirt && !r.tshirt_collected_at,
  })
  const [choices, setChoices] = useState<Record<string, Choice>>(() => Object.fromEntries(runners.map((r) => [r.id, {
    on: true,
    // Their size ran out, so someone must say what was actually given.
    size: r.tshirt_status === 'SIZE_SWAP_REQUIRED' ? '' : r.distributed_size ?? r.tshirt_size,
    exchange: false,
  }])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (id: string, patch: Partial<Choice>) => { setError(''); setChoices((c) => ({ ...c, [id]: { ...c[id]!, ...patch } })) }

  type Plan = Pick<HandoverEvent, 'participant_id' | 'action' | 'bib_handed' | 'tshirt_size'>
  const plan = runners.flatMap((r): Plan[] => {
    const c = choices[r.id]!
    const d = due(r)
    if (c.exchange) {
      return c.size && c.size !== r.distributed_size
        ? [{ participant_id: r.id, action: 'EXCHANGE', bib_handed: false, tshirt_size: c.size }] : []
    }
    if (!c.on || (!d.bib && !d.shirt)) return []
    return [{ participant_id: r.id, action: 'HANDOVER', bib_handed: d.bib, tshirt_size: d.shirt ? c.size || null : null }]
  })
  const needSize = runners.filter((r) => choices[r.id]!.on && due(r).shirt && !choices[r.id]!.size)

  async function save() {
    if (needSize.length) return setError(`Choose the T-shirt size given to ${needSize.map((r) => r.full_name).join(', ')}.`)
    setBusy(true)
    const handed_over_at = new Date().toISOString()
    try {
      await recordHandovers(plan.map((p) => ({ ...p, handed_over_at, client_event_id: crypto.randomUUID() })))
      onClose(`Saved. ${kits(plan.length)} handed over.`)
    } catch {
      setError('This phone could not save the handover. Free up some storage and try again.')
      setBusy(false)
    }
  }

  const one = runners.length === 1
  return (
    <section>
      <h2 className="mb-3 text-2xl">{one ? '1 runner' : `${runners.length} runners`}, order {runners[0]!.order_code}</h2>
      {one && <button className="btn-plain btn-small mb-3" onClick={onGroup}>Show everyone in this order</button>}
      {!duty.bib && !duty.shirt && <Notice tone="warn">Go back and tick what this counter hands over: bibs, T-shirts or both.</Notice>}

      {runners.map((r) => {
        const c = choices[r.id]!
        const d = due(r)
        const open = d.bib || d.shirt
        return (
          <article key={r.id} className="panel mb-3">
            <div className="flex items-start gap-3">
              <input type="checkbox" className="mt-1 size-6 shrink-0" aria-label={`Hand over to ${r.full_name}`}
                checked={open && c.on} disabled={!open} onChange={(e) => set(r.id, { on: e.target.checked })} />
              <div className="flex-1">
                <p className="figure inline-block rounded-lg bg-acc px-3 py-1.5 text-4xl text-night">{r.bib_number ?? 'No bib yet'}</p>
                <p className="mt-1 text-lg font-semibold">{r.full_name}</p>
                <p className="text-muted">{r.category_code}, {GENDER[r.gender]}{r.aadhaar_last4 && `, Aadhaar ends ${r.aadhaar_last4}`}</p>
                <p className="mt-2 flex flex-wrap gap-2">
                  {r.bib_collected_at && <Tag tone="ok">Bib given</Tag>}
                  {r.tshirt_collected_at ? <Tag tone="ok">T-shirt {r.distributed_size} given</Tag>
                    : r.tshirt_status === 'SIZE_SWAP_REQUIRED' ? <Tag tone="warn">{r.tshirt_size} ran out, choose another size</Tag>
                    : <Tag tone="plain">Registered size {r.tshirt_size}</Tag>}
                </p>
              </div>
            </div>
            {((d.shirt && c.on) || c.exchange) && (
              <label className="mt-3 flex items-center gap-3">
                <span className="font-semibold">{c.exchange ? 'New size' : 'Size given'}</span>
                <select className="field flex-1" value={c.size} onChange={(e) => set(r.id, { size: e.target.value })}>
                  <option value="" disabled>Choose</option>
                  {[...new Set([...stock.map((x) => x.size), r.tshirt_size])].map((s) => {
                    const spare = stock.find((x) => x.size === s)?.available
                    return <option key={s} value={s}>{s}{spare !== undefined && ` (${Math.max(0, spare)} spare)`}</option>
                  })}
                </select>
              </label>
            )}
            {duty.shirt && r.tshirt_collected_at && !c.exchange && (
              <button className="mt-2 min-h-10 font-semibold text-link underline" onClick={() => set(r.id, { exchange: true })}>Exchange for another size</button>
            )}
          </article>
        )
      })}

      {error && <Notice tone="bad">{error}</Notice>}
      <div className="sticky bottom-0 -mx-4 flex gap-3 border-t border-line bg-paper px-4 py-3">
        <button className="btn-plain" onClick={() => onClose()}>Back</button>
        <button className="btn flex-1" disabled={busy || !plan.length} onClick={save}>
          {plan.length ? `Hand over ${kits(plan.length)}` : 'Nothing to hand over'}
        </button>
      </div>
    </section>
  )
}
