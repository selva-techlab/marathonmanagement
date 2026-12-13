'use client'
import { useState, type FormEvent } from 'react'
import { Labelled, Notice } from '../ui'
import { orgApi, useAction, useOrg } from './session'

interface Event {
  event_name: string; event_date: string; venue: string; expo_info: string; registration_open: boolean; registration_opens: string | null; registration_closes: string | null
  bank_details: Partial<Record<'account_name' | 'account_number' | 'ifsc' | 'bank', string>>
}
interface Category { code: string; title: string; min_age: number; max_age: number; fee_paise: number; active: boolean; places: number; taken: number }
interface Data { event: Event; categories: Category[]; sizes: { size: string; active: boolean }[] }

export function Settings() {
  const { data, error, reload } = useOrg<Data>('/settings')
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  return (
    <div className="space-y-5">
      <EventForm event={data.event} reload={reload} />
      <section className="panel">
        <h2 className="text-2xl">Categories, fees and ages</h2>
        <p className="mb-3 text-muted">Ages are completed years on race day. A new fee applies only to new registrations.</p>
        <div className="space-y-3">{data.categories.map((c) => <CategoryForm key={c.code} category={c} reload={reload} />)}</div>
        <NewCategory reload={reload} />
      </section>
      <Sizes key={data.sizes.map((s) => s.size + s.active).join()} sizes={data.sizes} reload={reload} />
    </div>
  )
}

function Saved({ text }: { text: string }) { return text ? <p role="status" className="mt-2 font-semibold">{text}</p> : null }

function EventForm({ event: e, reload }: { event: Event; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [note, setNote] = useState('')
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault()
    const f = new FormData(ev.currentTarget), text = (k: string) => String(f.get(k) ?? '')
    setNote('')
    void run(async () => {
      await orgApi('/settings/event', { method: 'PUT', body: {
        event_name: text('event_name'), event_date: text('event_date'), venue: text('venue'), expo_info: text('expo_info'), registration_open: !!f.get('registration_open'),
        registration_opens: text('registration_opens') || null, registration_closes: text('registration_closes') || null,
        bank_details: { account_name: text('account_name'), account_number: text('account_number'), ifsc: text('ifsc'), bank: text('bank') },
      } })
      await reload()
      setNote('Saved. The public page shows it within a minute.')
    })
  }
  const input = (name: keyof Event, label: string, props: object = {}) => <Labelled label={label}><input name={name} className="field" defaultValue={(e[name] as string | null) ?? ''} {...props} /></Labelled>
  const bank = (name: keyof Event['bank_details'], label: string) => <Labelled label={label}><input name={name} className="field" autoComplete="off" defaultValue={e.bank_details[name] ?? ''} /></Labelled>
  return (
    <form onSubmit={submit} className="panel">
      <h2 className="mb-3 text-2xl">Event</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {input('event_name', 'Event name', { required: true })}
        {input('event_date', 'Race day', { type: 'date', required: true })}
        {input('venue', 'Venue', { required: true })}
        {input('expo_info', 'Kit collection (shown on the pass)', { maxLength: 500 })}
        {input('registration_opens', 'Registration opens (first day)', { type: 'date' })}
        {input('registration_closes', 'Registration closes (last day)', { type: 'date' })}
      </div>
      <label className="mt-4 flex min-h-11 items-center gap-2"><input name="registration_open" type="checkbox" className="size-5" defaultChecked={e.registration_open} />Accept public registrations (untick to stop at once)</label>
      <h3 className="mt-4 mb-2 text-xl">Bank account on invoices</h3>
      <div className="grid gap-4 sm:grid-cols-2">{bank('account_name', 'Account name')}{bank('account_number', 'Account number')}{bank('ifsc', 'IFSC')}{bank('bank', 'Bank and branch')}</div>
      {error && <Notice tone="bad">{error}</Notice>}
      <button className="btn mt-4" disabled={busy}>{busy ? 'Saving…' : 'Save event'}</button><Saved text={note} />
    </form>
  )
}

const categoryBody = (f: FormData) => ({
  title: f.get('title'), min_age: Number(f.get('min_age')), max_age: Number(f.get('max_age')), fee_paise: Math.round(Number(f.get('fee')) * 100),
})
const Fields = ({ c }: { c?: Category }) => (
  <>
    <Labelled label="Description"><input name="title" className="field" required maxLength={60} defaultValue={c?.title} /></Labelled>
    <Labelled label="Fee (₹)"><input name="fee" type="number" min="1" step="0.01" className="field" required defaultValue={c && c.fee_paise / 100} /></Labelled>
    <Labelled label="Lowest age"><input name="min_age" type="number" min="3" max="100" className="field" required defaultValue={c?.min_age} /></Labelled>
    <Labelled label="Highest age"><input name="max_age" type="number" min="3" max="100" className="field" required defaultValue={c?.max_age ?? 99} /></Labelled>
  </>
)

function CategoryForm({ category: c, reload }: { category: Category; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [note, setNote] = useState('')
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget, f = new FormData(form)
    setNote('')
    void run(async () => {
      await orgApi(`/settings/categories/${encodeURIComponent(c.code)}`, { method: 'PUT', body: { ...categoryBody(f), active: !!f.get('active'), add_places: Number(f.get('add_places')) } })
      ;(form.elements.namedItem('add_places') as HTMLInputElement).value = ''
      await reload()
      setNote('Saved.')
    })
  }
  return (
    <form onSubmit={submit} className="rounded-lg border border-line bg-paper p-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3"><h3 className="text-2xl">{c.code}</h3><p className="text-muted">{c.taken} of {c.places} places taken</p></div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5"><Fields c={c} /><Labelled label="Add places"><input name="add_places" type="number" min="0" max="50000" className="field" placeholder="0" /></Labelled></div>
      <div className="mt-3 flex flex-wrap items-center gap-4"><label className="flex min-h-11 items-center gap-2"><input name="active" type="checkbox" className="size-5" defaultChecked={c.active} />Offered on the form</label>
        <button className="btn-plain btn-small" disabled={busy}>{busy ? 'Saving…' : `Save ${c.code}`}</button></div>
      {error && <Notice tone="bad">{error}</Notice>}<Saved text={note} />
    </form>
  )
}

function NewCategory({ reload }: { reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [open, setOpen] = useState(false)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      await orgApi('/settings/categories', { body: { ...categoryBody(f), code: f.get('code'), bib_prefix: f.get('bib_prefix'), places: Number(f.get('places')) } })
      setOpen(false)
      await reload()
    })
  }
  if (!open) return <button className="btn-plain mt-4" onClick={() => setOpen(true)}>Add a category</button>
  return (
    <form onSubmit={submit} className="mt-3 rounded-lg border border-ink bg-paper p-4">
      <h3 className="mb-3 text-2xl">New category</h3>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Labelled label="Short name"><input name="code" className="field uppercase" required maxLength={10} placeholder="3K" /></Labelled><Fields />
        <Labelled label="Places"><input name="places" type="number" min="1" max="50000" className="field" required /></Labelled>
        <Labelled label="Bib letters"><input name="bib_prefix" className="field uppercase" required maxLength={3} placeholder="D" /></Labelled>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="mt-4 flex gap-2"><button className="btn" disabled={busy}>Add category</button><button type="button" className="btn-plain" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  )
}

function Sizes({ sizes, reload }: { sizes: Data['sizes']; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction()
  const [note, setNote] = useState('')
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const list = String(new FormData(e.currentTarget).get('sizes')).split(',').map((s) => s.trim()).filter(Boolean)
    setNote('')
    void run(async () => { await orgApi('/settings/sizes', { method: 'PUT', body: { sizes: list } }); await reload(); setNote('Saved.') })
  }
  const off = sizes.filter((s) => !s.active).map((s) => s.size)
  return (
    <form onSubmit={submit} className="panel">
      <h2 className="mb-3 text-2xl">T-shirt sizes</h2>
      <Labelled label="Sizes on the form, in order, separated by commas"><input name="sizes" className="field uppercase" required defaultValue={sizes.filter((s) => s.active).map((s) => s.size).join(', ')} /></Labelled>
      <p className="mt-2 text-sm text-muted">For children add sizes such as KIDS 28, KIDS 30. A new size can be chosen once you enter its stock under T-shirts.{off.length > 0 && ` Switched off: ${off.join(', ')}.`}</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <button className="btn mt-4" disabled={busy}>{busy ? 'Saving…' : 'Save sizes'}</button><Saved text={note} />
    </form>
  )
}
