'use client'
import { BLOOD_GROUPS, maskedAadhaar } from '@marathon/shared'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Labelled, Notice, Tag } from '../ui'
import { day, download, orgApi, queryString, useAction, useIsAdmin, useOrg, useSettled, when } from './session'

type Status = 'PAID' | 'FREE' | 'PENDING' | 'INVOICE_DUE' | 'REFUND_DUE'
interface Row {
  id: string; registration_no: string; full_name: string; aadhaar_last4: string | null; dob: string; gender: string; category: string; tshirt_size: string
  phone: string | null; bib_number: string | null; payment: Status; institution: string | null; bib_given: boolean; tshirt_given: boolean
}
interface List {
  rows: Row[]; total: number; page: number; pages: number
  options: { categories: string[]; sizes: string[]; institutions: { id: string; name: string }[]; statuses: Record<Status, string> }
}
const TONE: Record<Status, 'ok' | 'warn' | 'bad' | 'plain'> = { PAID: 'ok', FREE: 'ok', PENDING: 'plain', INVOICE_DUE: 'warn', REFUND_DUE: 'bad' }
const GENDERS = [['M', 'Male'], ['F', 'Female'], ['O', 'Other']] as const
const blank = { q: '', category: '', gender: '', size: '', status: '', source: '', institution: '' }

export function Registrations() {
  const admin = useIsAdmin()
  const [filters, setFilters] = useState(blank)
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const settled = useSettled(filters)
  const { data, error, reload } = useOrg<List>(`/registrations?${queryString({ ...settled, page })}`)
  const exporting = useAction()
  const set = (patch: Partial<typeof blank>) => { setFilters({ ...filters, ...patch }); setPage(1) }
  const pick = (key: keyof typeof blank, label: string, options: readonly (readonly [string, string])[]) => (
    <Labelled label={label}><select className="field" value={filters[key]} onChange={(e) => set({ [key]: e.target.value })}>
      <option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select></Labelled>
  )
  const same = (list: string[]) => list.map((v) => [v, v] as const)
  const save = (format: 'xlsx' | 'csv') => () => void exporting.run(() => download(`/export/registrations.${format}?${queryString(filters)}`, `registrations.${format}`))

  return (
    <div className="space-y-4">
      <section className="panel">
        <Labelled label="Search"><input className="field" type="search" placeholder="Name, mobile, last 4 of Aadhaar, registration ID or bib" value={filters.q} onChange={(e) => set({ q: e.target.value })} /></Labelled>
        {data && (
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {pick('category', 'Category', same(data.options.categories))}
            {pick('gender', 'Gender', GENDERS)}
            {pick('size', 'T-shirt', same(data.options.sizes))}
            {pick('status', 'Payment', Object.entries(data.options.statuses))}
            {pick('source', 'Registered by', [['public', 'Public form'], ['bulk', 'Institution']])}
            {pick('institution', 'Institution', data.options.institutions.map((i) => [i.id, i.name]))}
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <p className="mr-auto" role="status">{data && <><strong>{data.total.toLocaleString('en-IN')}</strong> {data.total === 1 ? 'person' : 'people'}</>}</p>
          {Object.values(filters).some(Boolean) && <button className="btn-plain btn-small" onClick={() => { setFilters(blank); setPage(1) }}>Clear filters</button>}
          {admin && <><button className="btn btn-small" disabled={exporting.busy || !data?.total} onClick={save('xlsx')}>Download Excel</button>
            <button className="btn-plain btn-small" disabled={exporting.busy || !data?.total} onClick={save('csv')}>Download CSV</button></>}
        </div>
        {admin && <p className="mt-2 text-sm text-muted">Downloads follow the filters and contain full Aadhaar numbers. Each one is recorded with your name. Delete the file when you no longer need it.</p>}
        {exporting.error && <Notice tone="bad">{exporting.error}</Notice>}
      </section>
      {error && <Notice tone="bad">{error}</Notice>}
      {data && !data.rows.length && <p className="panel">Nobody matches.</p>}
      {data && data.rows.length > 0 && (
        <section className="panel overflow-x-auto p-0">
          <table className="w-full min-w-[58rem]">
            <thead><tr className="border-b border-ink text-left">{['ID', 'Name', 'Aadhaar', 'Born', 'Category', 'T-shirt', 'Mobile', 'Bib', 'Payment', 'Kit'].map((h) => <th key={h} className="px-3 py-3">{h}</th>)}</tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-3 whitespace-nowrap tabular-nums">{r.registration_no}</td>
                  <td className="px-3 py-1"><button className="min-h-10 text-left font-semibold text-link underline" onClick={() => setOpen(r.id)}>{r.full_name}</button>{r.institution && <span className="block text-sm font-normal text-muted">{r.institution}</span>}</td>
                  <td className="px-3 whitespace-nowrap tabular-nums">{maskedAadhaar(r.aadhaar_last4) || 'None'}</td>
                  <td className="px-3 whitespace-nowrap">{day(r.dob, true)}</td>
                  <td className="px-3">{r.category}</td><td className="px-3 whitespace-nowrap">{r.tshirt_size}</td>
                  <td className="px-3 tabular-nums">{r.phone}</td><td className="px-3 font-semibold">{r.bib_number}</td>
                  <td className="px-3"><Tag tone={TONE[r.payment]}>{data.options.statuses[r.payment]}</Tag></td>
                  <td className="px-3 whitespace-nowrap">{r.bib_given && r.tshirt_given ? 'Given' : r.bib_given ? 'Bib only' : r.tshirt_given ? 'T-shirt only' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {data && data.pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <button className="btn-plain btn-small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="tabular-nums">Page {data.page} of {data.pages}</span>
          <button className="btn-plain btn-small" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
      {open && <Person key={open} id={open} options={data?.options} onOpen={setOpen} onClose={() => { setOpen(null); void reload() }} />}
    </div>
  )
}

interface Detail {
  id: string; registration_no: string; full_name: string; aadhaar: string; dob: string; gender: string; category_code: string; tshirt_size: string; tshirt_status: string
  distributed_size: string | null; blood_group: string; phone: string | null; emergency_name: string | null; emergency_phone: string | null; bib_number: string | null
  bib_collected_at: string | null; tshirt_collected_at: string | null; registration_source: string; created_at: string; institution: string | null
  order_code: string; payment_method: string; payment: Status
  family: { id: string; registration_no: string; full_name: string }[]
  history: { at: string; actor: string; action: string; detail: Record<string, unknown> }[]
}
const FIELD_NAMES: Record<string, string> = {
  full_name: 'Name', dob: 'Date of birth', gender: 'Gender', phone: 'Mobile', blood_group: 'Blood group', emergency_name: 'Emergency contact',
  emergency_phone: 'Emergency number', tshirt_size: 'T-shirt', aadhaar: 'Aadhaar', category: 'Category',
}

function Person({ id, options, onOpen, onClose }: { id: string; options?: List['options']; onOpen: (id: string) => void; onClose: () => void }) {
  const admin = useIsAdmin()
  const { data: p, error, reload } = useOrg<Detail>(`/registrations/${id}`)
  const [editing, setEditing] = useState(false)
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { box.current?.showModal() }, [])
  const line = (label: string, value: ReactNode) => <><dt className="text-muted">{label}</dt><dd className="break-words">{value || 'Not given'}</dd></>
  return (
    <dialog ref={box} onClose={onClose} aria-label="Registration" className="m-auto max-h-[92dvh] w-full max-w-2xl overflow-auto rounded-xl bg-paper p-5 text-ink backdrop:bg-black/60">
      {error && <Notice tone="bad">{error}</Notice>}
      {!p ? !error && <p>Loading…</p> : (
        <>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h2 className="text-3xl">{p.full_name}</h2><p className="text-muted">{p.registration_no}, order {p.order_code}</p></div>
            <Tag tone={TONE[p.payment]}>{options?.statuses[p.payment] ?? p.payment}</Tag>
          </div>
          {editing ? <EditForm person={p} options={options} onDone={async (saved) => { if (saved) await reload(); setEditing(false) }} /> : (
            <>
              <KitDesk person={p} sizes={options?.sizes ?? []} reload={reload} />
              <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
                {line('Aadhaar', <span className="tabular-nums">{p.aadhaar.replace(/(\d{4})(?=\d)/g, '$1 ')}</span>)}
                {line('Date of birth', day(p.dob, true))}
                {line('Gender', GENDERS.find(([g]) => g === p.gender)?.[1])}
                {line('Category', p.category_code)}
                {line('Blood group', p.blood_group === 'UNKNOWN' ? 'Don’t know' : p.blood_group)}
                {line('Mobile', p.phone && <a className="text-link underline" href={`tel:+91${p.phone}`}>{p.phone}</a>)}
                {line('Emergency', p.emergency_name && <>{p.emergency_name}, <a className="text-link underline" href={`tel:+91${p.emergency_phone}`}>{p.emergency_phone}</a></>)}
                {line('Registered', `${when(p.created_at)}, ${p.institution ?? 'public form'}`)}
                {p.family.length > 0 && line('Registered with', p.family.map((f) => <button key={f.id} className="mr-3 min-h-8 font-semibold text-link underline" onClick={() => onOpen(f.id)}>{f.full_name}</button>))}
              </dl>
              {p.history.length > 0 && (
                <section className="mb-4"><h3 className="mb-1 text-xl">History</h3>
                  <ul className="divide-y divide-line text-sm">{p.history.map((h, i) => <li key={i} className="py-1.5"><span className="text-muted">{when(h.at)}, {h.actor}:</span> {describe(h)}</li>)}</ul></section>
              )}
            </>
          )}
          {!editing && <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            {admin && <button className="btn-plain" onClick={() => setEditing(true)}>Edit details</button>}
            <button className="btn" onClick={() => box.current?.close()}>Close</button>
          </div>}
        </>
      )}
    </dialog>
  )
}

function describe({ action, detail }: Detail['history'][number]): string {
  if (action === 'CHECK_IN') return [detail.bib && 'gave the bib', detail.tshirt && `${detail.exchange ? 'exchanged the T-shirt for' : 'gave T-shirt'} ${detail.tshirt}`].filter(Boolean).join(', ')
  return Object.entries(detail as Record<string, [string | null, string]>).map(([k, v]) => `${FIELD_NAMES[k] ?? k} changed from ${v[0] || 'empty'} to ${v[1] || 'empty'}`).join('; ')
}

/** Marks what is handed over. A paid registration only; the API refuses anything else. */
function KitDesk({ person: p, sizes, reload }: { person: Detail; sizes: string[]; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [size, setSize] = useState(p.distributed_size ?? p.tshirt_size)
  const give = (body: object) => () => void run(async () => { await orgApi(`/registrations/${p.id}/check-in`, { body }); await reload() })
  if (p.payment !== 'PAID' && p.payment !== 'FREE') return <Notice tone="warn">Not paid yet, so no kit can be given.</Notice>
  const bibDue = !p.bib_collected_at && !!p.bib_number, shirtDue = !p.tshirt_collected_at
  return (
    <section className="panel">
      <div className="flex flex-wrap items-center gap-3">
        <p className="figure rounded-lg bg-acc px-3 py-1.5 text-4xl text-night">{p.bib_number ?? 'No bib yet'}</p>
        <p className="flex-1 text-sm">{p.bib_collected_at ? `Bib given ${when(p.bib_collected_at)}. ` : 'Bib not given. '}{p.tshirt_collected_at ? `T-shirt ${p.distributed_size} given ${when(p.tshirt_collected_at)}.` : `T-shirt ${p.tshirt_size} not given.`}
          {p.tshirt_status === 'SIZE_SWAP_REQUIRED' && <strong className="block text-caution">Size {p.tshirt_size} ran out. Choose another size.</strong>}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Labelled label={shirtDue ? 'Size given' : 'Exchange for'}><select className="field" value={size} onChange={(e) => setSize(e.target.value)}>{[...new Set([...sizes, p.tshirt_size])].map((s) => <option key={s}>{s}</option>)}</select></Labelled>
        {bibDue && shirtDue && <button className="btn" disabled={busy} onClick={give({ bib: true, tshirt_size: size })}>Give full kit</button>}
        {bibDue && <button className="btn-plain" disabled={busy} onClick={give({ bib: true, tshirt_size: null })}>Bib only</button>}
        {shirtDue ? <button className="btn-plain" disabled={busy} onClick={give({ bib: false, tshirt_size: size })}>T-shirt only</button>
          : <button className="btn-plain" disabled={busy || size === p.distributed_size} onClick={give({ bib: false, tshirt_size: size, exchange: true })}>Exchange</button>}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </section>
  )
}

function EditForm({ person: p, options, onDone }: { person: Detail; options?: List['options']; onDone: (saved: boolean) => Promise<void> }) {
  const { busy, error, run } = useAction()
  const before: Record<string, string> = {
    full_name: p.full_name, aadhaar: p.aadhaar, dob: p.dob, gender: p.gender, category_code: p.category_code, tshirt_size: p.tshirt_size,
    blood_group: p.blood_group, phone: p.phone ?? '', emergency_name: p.emergency_name ?? '', emergency_phone: p.emergency_phone ?? '',
  }
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const now = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    const changes = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== before[k]))
    void run(async () => {
      if (Object.keys(changes).length) await orgApi(`/registrations/${p.id}`, { method: 'PATCH', body: changes })
      await onDone(true)
    })
  }
  const input = (name: string, label: string, props: object = {}) => <Labelled label={label}><input name={name} className="field" defaultValue={before[name]} {...props} /></Labelled>
  const select = (name: string, label: string, list: readonly (readonly [string, string])[]) => (
    <Labelled label={label}><select name={name} className="field" defaultValue={before[name]}>{list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labelled>
  )
  return (
    <form onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        {input('full_name', 'Full name', { required: true })}
        {input('aadhaar', 'Aadhaar number', { inputMode: 'numeric', maxLength: 14 })}
        {input('dob', 'Date of birth', { type: 'date', required: true })}
        {select('gender', 'Gender', GENDERS)}
        {select('category_code', 'Category', (options?.categories ?? [p.category_code]).map((c) => [c, c]))}
        {select('tshirt_size', 'T-shirt size', [...new Set([...(options?.sizes ?? []), p.tshirt_size])].map((s) => [s, s]))}
        {select('blood_group', 'Blood group', [['', 'Not given'], ...BLOOD_GROUPS.map((b) => [b, b] as const), ['UNKNOWN', 'Don’t know']])}
        {input('phone', 'Mobile', { type: 'tel', required: true })}
        {input('emergency_name', 'Emergency contact name')}
        {input('emergency_phone', 'Emergency contact number', { type: 'tel' })}
      </div>
      <p className="mt-3 text-sm text-muted">Every change is recorded with your name. A new category gives a new bib number; any difference in the fee is yours to collect or refund.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="mt-4 flex justify-end gap-2"><button type="button" className="btn-plain" onClick={() => void onDone(false)}>Cancel</button><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    </form>
  )
}
