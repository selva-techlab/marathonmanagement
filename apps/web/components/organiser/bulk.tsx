'use client'
import { rupees, toCsv, type BulkReport, type BulkRow } from '@marathon/shared'
import { useRef, useState, type FormEvent } from 'react'
import { API_URL } from '@/lib/api'
import { Labelled, Notice, Tag } from '../ui'
import { download, orgApi, saveBlob, useAction, useOrg } from './session'

interface Institution {
  id: string; name: string; kind: string; contact_person: string; contact_phone: string; contact_email: string | null; address: string | null; gstin: string | null
  confirmed: number; waiting: number
}
const KINDS: Record<string, string> = { SCHOOL: 'School', COLLEGE: 'College', CORPORATE: 'Company', RUNNING_CLUB: 'Running club', OTHER: 'Other' }
const MODES = { OFFLINE: 'Paid offline', INVOICE: 'Invoice', FREE: 'Free entry' } as const
type Mode = keyof typeof MODES

export function Bulk() {
  const { data, error, reload } = useOrg<{ institutions: Institution[] }>('/institutions')
  const [editing, setEditing] = useState<Institution | 'new' | null>(null)
  const [chosen, setChosen] = useState('')
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const list = data.institutions
  const institution = list.find((i) => i.id === chosen)
  return (
    <div className="space-y-5">
      <section className="panel">
        <h2 className="mb-3 flex items-center gap-2.5 text-2xl"><span className="step-no" aria-hidden="true">1</span>Institution</h2>
        {editing ? <InstitutionForm key={editing === 'new' ? 'new' : editing.id} old={editing === 'new' ? null : editing} onDone={async (id) => { if (id) { await reload(); setChosen(id) } setEditing(null) }} /> : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              {list.length > 0 && <div className="min-w-64 flex-1"><Labelled label="Choose an institution"><select className="field" value={chosen} onChange={(e) => setChosen(e.target.value)}>
                <option value="">Choose</option>{list.map((i) => <option key={i.id} value={i.id}>{i.name} ({KINDS[i.kind]})</option>)}</select></Labelled></div>}
              <button className={list.length ? 'btn-plain' : 'btn'} onClick={() => setEditing('new')}>Add an institution</button>
              {institution && <button className="btn-plain" onClick={() => setEditing(institution)}>Edit</button>}
            </div>
            {institution && <p className="mt-3 text-muted">{institution.contact_person}, {institution.contact_phone}{institution.contact_email && `, ${institution.contact_email}`}{institution.address && `, ${institution.address}`}. Registered so far: {institution.confirmed}{institution.waiting > 0 && `, and ${institution.waiting} waiting for payment`}.</p>}
          </>
        )}
      </section>
      {institution && !editing && <Upload key={institution.id} institution={institution} reload={reload} />}
    </div>
  )
}

function InstitutionForm({ old, onDone }: { old: Institution | null; onDone: (id: string | null) => Promise<void> }) {
  const { busy, error, run } = useAction()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    void run(async () => {
      const { id } = await orgApi<{ id: string }>(old ? `/institutions/${old.id}` : '/institutions', { method: old ? 'PUT' : 'POST', body })
      await onDone(id)
    })
  }
  return (
    <form onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Labelled label="Name"><input name="name" className="field" required minLength={2} maxLength={200} defaultValue={old?.name} /></Labelled>
        <Labelled label="Type"><select name="kind" className="field" defaultValue={old?.kind}>{Object.entries(KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labelled>
        <Labelled label="Contact person"><input name="contact_person" className="field" required minLength={2} maxLength={100} defaultValue={old?.contact_person} /></Labelled>
        <Labelled label="Mobile"><input name="contact_phone" type="tel" className="field" required defaultValue={old?.contact_phone} /></Labelled>
        <Labelled label="Email (optional)"><input name="contact_email" type="email" className="field" defaultValue={old?.contact_email ?? ''} /></Labelled>
        <Labelled label="GSTIN (optional)"><input name="gstin" className="field uppercase" maxLength={15} defaultValue={old?.gstin ?? ''} /></Labelled>
        <div className="sm:col-span-2"><Labelled label="Address"><input name="address" className="field" maxLength={500} defaultValue={old?.address ?? ''} /></Labelled></div>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="mt-4 flex gap-2"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save institution'}</button><button type="button" className="btn-plain" onClick={() => void onDone(null)}>Cancel</button></div>
    </form>
  )
}

interface Imported { id: string; order_code: string; status: string; imported: number; total_amount_paise: number }

function Upload({ institution, reload }: { institution: Institution; reload: () => Promise<void> }) {
  const check = useAction(), save = useAction()
  const [file, setFile] = useState('')
  const [report, setReport] = useState<BulkReport | null>(null)
  const [mode, setMode] = useState<Mode>('OFFLINE')
  const [reference, setReference] = useState('')
  const [done, setDone] = useState<Imported | null>(null)
  const key = useRef('') // one per preview, so a second press cannot import twice

  const choose = (f: File | undefined) => {
    if (!f) return
    setReport(null); setDone(null); setFile(f.name)
    void check.run(async () => {
      const form = new FormData()
      form.set('file', f)
      const res = await fetch(`${API_URL}/organiser/bulk/validate`, { method: 'POST', body: form, credentials: 'include' }).catch(() => null)
      if (!res) throw new Error('No connection to the server. Check the internet and try again.')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.message ?? (res.status === 413 ? 'This file is larger than 3 MB. Use the template, without pictures.' : 'The file could not be checked.'))
      if (data.fatal) throw new Error(data.fatal)
      key.current = crypto.randomUUID()
      setReport(data)
    })
  }
  const good = report?.rows.filter((r) => !r.errors.length) ?? [], bad = report?.rows.filter((r) => r.errors.length) ?? []
  const submit = () => void save.run(async () => {
    setDone(await orgApi<Imported>('/bulk/import', {
      body: { idempotency_key: key.current, institution_id: institution.id, payment_mode: mode, reference, runners: good.map((r) => r.runner) }, timeout: 120_000,
    }))
    setReport(null)
    await reload()
  })
  const errorFile = () => saveBlob(new Blob([toCsv([
    ['Row in your file', 'Full Name', 'Aadhaar Number', 'DOB', 'What to correct'],
    ...bad.map((r) => [r.row, r.runner.full_name, r.runner.aadhaar, r.runner.dob, r.errors.join('. ')]),
  ])], { type: 'text/csv' }), 'rows-to-correct.csv')

  return (
    <>
      <section className="panel">
        <h2 className="mb-3 flex items-center gap-2.5 text-2xl"><span className="step-no" aria-hidden="true">2</span>Participant list</h2>
        <p className="mb-3">Download the template, fill one row per person, then choose the file here. Nothing is saved until you press Import.</p>
        <div className="flex flex-wrap items-end gap-3">
          <button className="btn-plain" disabled={check.busy} onClick={() => void check.run(() => download('/bulk/template.xlsx', 'bulk-registration-template.xlsx'))}>Download Excel template</button>
          <div className="min-w-64 flex-1"><Labelled label="Filled file (.xlsx or .csv)"><input type="file" className="field py-2.5" accept=".xlsx,.csv" disabled={check.busy}
            onChange={(e) => { choose(e.target.files?.[0]); e.target.value = '' }} /></Labelled></div>
        </div>
        {check.busy && <p role="status" className="mt-3">Checking…</p>}
        {check.error && <Notice tone="bad">{check.error}</Notice>}
        {done && <Notice tone="ok"><strong>{done.imported} people imported</strong> for {institution.name}, order {done.order_code}, {rupees(done.total_amount_paise)}.{' '}
          {done.status === 'CONFIRMED' ? 'They are confirmed and have bib numbers.' : <>They are confirmed when you approve the bank transfer under Orders. <a className="font-semibold text-link underline" href={`/order/${done.id}`} target="_blank">Open the invoice</a></>}</Notice>}
      </section>

      {report && (
        <section className="panel">
          <h2 className="mb-2 flex items-center gap-2.5 text-2xl"><span className="step-no" aria-hidden="true">3</span>Check and import</h2>
          <p className="mb-3 break-words text-muted">{file}</p>
          <div className="mb-4 flex flex-wrap items-center gap-3"><Tag tone="ok">{good.length} ready</Tag>{bad.length > 0 && <><Tag tone="bad">{bad.length} with errors</Tag><button className="btn-plain btn-small" onClick={errorFile}>Download error report</button></>}</div>
          {bad.length > 0 && <Rows title="These rows will not be imported" rows={bad} errors />}
          {good.length > 0 && <Rows title="Ready to import" rows={good} />}
          {report.shortages.length > 0 && <Notice tone="bad"><strong>Not enough T-shirts.</strong> {report.shortages.map((s) => `${s.size}: ${s.requested} needed, ${s.available} spare`).join('. ')}. Add stock under T-shirts or change the sizes in the file, then choose it again.</Notice>}
          {good.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <div className="flex flex-wrap items-end gap-4">
                <Labelled label="Payment"><select className="field" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>{Object.entries(MODES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labelled>
                {mode === 'OFFLINE' && <Labelled label="Receipt or transfer number (optional)"><input className="field" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} /></Labelled>}
                <p className="pb-2"><span className="figure block text-4xl">{mode === 'FREE' ? '₹0' : rupees(report.total_paise)}</span></p>
                <button className="btn ml-auto" disabled={save.busy || report.shortages.length > 0} onClick={submit}>{save.busy ? 'Importing…' : `Import ${good.length} ${good.length === 1 ? 'person' : 'people'}`}</button>
              </div>
              <p className="mt-2 text-sm text-muted">{{ OFFLINE: 'You already have the money. Bibs are assigned now.', INVOICE: 'You get an invoice link to send. Bibs are assigned when you approve the bank transfer.', FREE: 'Nothing to pay. Bibs are assigned now.' }[mode]}</p>
              {save.error && <Notice tone="bad">{save.error}</Notice>}
            </div>
          )}
        </section>
      )}
    </>
  )
}

function Rows({ title, rows, errors }: { title: string; rows: BulkRow[]; errors?: boolean }) {
  return (
    <details className="mb-3" open={errors || rows.length <= 10}>
      <summary className="min-h-10 cursor-pointer py-2 font-semibold">{title} ({rows.length})</summary>
      <div className="max-h-96 overflow-auto rounded-lg border border-line">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="sticky top-0 bg-card"><tr className="text-left">{['Row', 'Name', 'Aadhaar', 'DOB', errors ? 'What to correct' : 'Category', ...(errors ? [] : ['T-shirt', 'Blood'])].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
          <tbody>{rows.map(({ row, runner: r, errors: e }) => (
            <tr key={row} className="border-t border-line"><td className="px-3 py-1.5 tabular-nums">{row}</td><td className="px-3">{r.full_name}</td><td className="px-3 tabular-nums">{r.aadhaar}</td><td className="px-3 whitespace-nowrap">{r.dob}</td>
              {errors ? <td className="px-3 font-semibold text-alarm">{e.join('. ')}</td> : <><td className="px-3">{r.category_code}</td><td className="px-3">{r.tshirt_size}</td><td className="px-3">{r.blood_group === 'UNKNOWN' ? '' : r.blood_group}</td></>}</tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  )
}
