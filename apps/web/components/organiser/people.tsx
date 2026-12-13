'use client'
import { useContext, useRef, type FormEvent } from 'react'
import { Labelled, Notice, Tag } from '../ui'
import { MeContext, orgApi, useAction, useOrg, when } from './session'
import { Volunteers } from './volunteers'

interface Organiser { user_id: string; email: string; full_name: string; role: 'ADMIN' | 'VOLUNTEER'; created_at: string; added_by: string | null }
const ROLE = { ADMIN: 'Admin', VOLUNTEER: 'Volunteer' } as const

export function People() {
  return <div className="space-y-5"><Organisers /><Volunteers /><Activity /></div>
}

function Organisers() {
  const me = useContext(MeContext)!
  const { data, error, reload } = useOrg<{ organisers: Organiser[] }>('/organisers')
  const action = useAction()
  const form = useRef<HTMLFormElement>(null)
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    void action.run(async () => { await orgApi('/organisers', { body }); form.current?.reset(); await reload() })
  }
  const change = (o: Organiser, options: { method: string; body?: object }) => void action.run(async () => { await orgApi(`/organisers/${o.user_id}`, options); await reload() })
  return (
    <section className="panel">
      <h2 className="text-2xl">Organisers</h2>
      <p className="mb-3 text-muted">An Admin can do everything. A Volunteer can view registrations, with Aadhaar masked, and hand out kits.</p>
      <ul className="divide-y divide-line">
        {data.organisers.map((o) => (
          <li key={o.user_id} className="flex flex-wrap items-center gap-3 py-2">
            <p className="min-w-56 flex-1"><strong>{o.full_name || o.email}</strong>{o.full_name && <span className="block text-sm text-muted">{o.email}</span>}</p>
            <Tag tone={o.role === 'ADMIN' ? 'ok' : 'plain'}>{ROLE[o.role]}</Tag>
            {o.email === me.email ? <span className="text-sm text-muted">This is you</span> : <>
              <button className="btn-plain btn-small" disabled={action.busy} onClick={() => change(o, { method: 'PATCH', body: { role: o.role === 'ADMIN' ? 'VOLUNTEER' : 'ADMIN' } })}>Make {ROLE[o.role === 'ADMIN' ? 'VOLUNTEER' : 'ADMIN']}</button>
              <button className="btn-plain btn-small" disabled={action.busy} onClick={() => { if (confirm(`Remove ${o.full_name || o.email}? They are signed out at once.`)) change(o, { method: 'DELETE' }) }}>Remove</button></>}
          </li>
        ))}
      </ul>
      <form ref={form} onSubmit={add} className="mt-4 border-t border-line pt-4">
        <h3 className="mb-3 text-xl">Add an organiser</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Labelled label="Name"><input name="full_name" className="field" required minLength={2} maxLength={100} autoComplete="off" /></Labelled>
          <Labelled label="Email"><input name="email" type="email" className="field" required autoComplete="off" /></Labelled>
          <Labelled label="Role"><select name="role" className="field" defaultValue="VOLUNTEER"><option value="VOLUNTEER">Volunteer</option><option value="ADMIN">Admin</option></select></Labelled>
          <Labelled label="First password"><input name="password" type="password" className="field" required minLength={10} maxLength={72} autoComplete="new-password" /></Labelled>
        </div>
        <p className="mt-2 text-sm text-muted">At least 10 characters. Tell it to them in person; they can change it with “Forgot password?”.</p>
        {action.error && <Notice tone="bad">{action.error}</Notice>}
        <button className="btn mt-3" disabled={action.busy}>Add organiser</button>
      </form>
    </section>
  )
}

interface Entry { id: number; at: string; actor: string; action: string; entity_id: string | null; detail: Record<string, unknown> }
const ACTIONS: Record<string, string> = {
  SIGN_IN: 'signed in', RESET_PASSWORD: 'reset their password', VIEW_AADHAAR: 'opened the full details of', EDIT_PARTICIPANT: 'edited', CHECK_IN: 'gave a kit to',
  DOWNLOAD_REGISTRATIONS: 'downloaded registrations', DOWNLOAD_EXPENSES: 'downloaded expenses', BULK_IMPORT: 'imported a list, order', ADD_INSTITUTION: 'added institution', EDIT_INSTITUTION: 'edited institution',
  ADD_ORGANISER: 'added organiser', REMOVE_ORGANISER: 'removed organiser', CHANGE_ROLE: 'changed the role of', CHANGE_SETTINGS: 'changed settings:', CHANGE_STOCK: 'changed stock of size', EDIT_ROUTE: 'changed the route of',
  DELETE_EXPENSE: 'deleted expense', APPROVE_TRANSFER: 'approved the bank transfer for order', REJECT_TRANSFER: 'rejected the bank transfer for order',
}

function Activity() {
  const { data, error, reload } = useOrg<{ entries: Entry[] }>('/audit')
  return (
    <section className="panel">
      <div className="mb-2 flex items-center justify-between gap-3"><h2 className="text-2xl">Activity log</h2><button className="btn-plain btn-small" onClick={() => void reload()}>Refresh</button></div>
      <p className="mb-2 text-sm text-muted">The last 300 actions. Entries cannot be changed or deleted.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <ul className="max-h-[28rem] divide-y divide-line overflow-auto text-sm">
        {data?.entries.map((e) => {
          const { rows, format, filters } = e.detail as { rows?: number; format?: string; filters?: Record<string, string> }
          const extra = rows === undefined ? '' : `: ${rows} rows${format ? ` (${format})` : ''}${filters && Object.keys(filters).length ? `, filtered by ${Object.entries(filters).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`
          return <li key={e.id} className="py-1.5"><span className="text-muted">{when(e.at)}</span> <strong>{e.actor}</strong> {ACTIONS[e.action] ?? e.action}{e.entity_id && ` ${e.entity_id}`}{extra}</li>
        })}
      </ul>
    </section>
  )
}
