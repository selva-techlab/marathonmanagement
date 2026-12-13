'use client'
import { useEffect, useState, type FormEvent } from 'react'
import { Labelled, Notice, TopBar } from '../ui'
import { Ledger } from './ledger'
import { Orders } from './orders'
import { downloadCsv, inr, supabase, useAction, useAdmin } from './session'
import { Stock } from './stock'
import { Volunteers } from './volunteers'

const TABS = ['Overview', 'Orders', 'T-shirts', 'Money', 'Volunteers'] as const
type Tab = (typeof TABS)[number]

export function AdminApp() {
  const [email, setEmail] = useState<string | null | undefined>(undefined)
  const [tab, setTab] = useState<Tab>('Overview')
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setEmail(session?.user.email ?? null))
    return () => data.subscription.unsubscribe()
  }, [])

  if (email === undefined) return null
  if (!email) return <SignIn />
  return (
    <>
      <TopBar title="Organizer desk">
        <span className="hidden text-sm sm:block">{email}</span>
        <button className="min-h-11 rounded-full bg-white px-4 text-sm font-semibold text-[#a8341f]" onClick={() => void supabase.auth.signOut()}>Sign out</button>
      </TopBar>
      <div className="mx-auto max-w-7xl gap-7 px-4 py-6 xl:grid xl:grid-cols-[160px_minmax(0,1fr)]">
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b-2 border-line pb-2 xl:sticky xl:top-6 xl:mb-0 xl:flex-col xl:self-start xl:border-0 xl:pb-0" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}
              className={`min-h-11 rounded-lg px-4 text-left font-semibold whitespace-nowrap ${tab === t ? 'bg-track text-white' : 'hover:bg-card'}`}>{t}</button>
          ))}
        </nav>
        <main className="min-w-0">
        {tab === 'Overview' && <Overview go={setTab} />}
        {tab === 'Orders' && <Orders />}
        {tab === 'T-shirts' && <Stock />}
        {tab === 'Money' && <Ledger />}
        {tab === 'Volunteers' && <Volunteers />}
        </main>
      </div>
    </>
  )
}

function SignIn() {
  const { busy, error, run } = useAction()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      const { error } = await supabase.auth.signInWithPassword({ email: String(f.get('email')), password: String(f.get('password')) })
      if (error) throw new Error(error.code === 'invalid_credentials' ? 'The email or password is wrong.' : error.message)
    })
  }
  return (
    <><TopBar title="Organizer desk" /><main className="mx-auto max-w-md px-4 py-12">
      <h2 className="mb-5 text-4xl">Sign in</h2>
      <form onSubmit={submit} className="panel space-y-4">
        <Labelled label="Email"><input name="email" type="email" className="field" required autoComplete="username" /></Labelled>
        <Labelled label="Password"><input name="password" type="password" className="field" required autoComplete="current-password" /></Labelled>
        {error && <Notice tone="bad">{error}</Notice>}
        <button className="btn w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main></>
  )
}

interface Summary {
  ledger: { registration_income: number; net_cash: number }
  categories: { code: string; title: string; bibs: number; assigned: number }[]
  counts: Record<'neft_waiting' | 'volunteers_waiting' | 'orders_flagged' | 'size_swaps' | 'whatsapp_failed' | 'runners' | 'kits_collected', number>
}

function Overview({ go }: { go: (t: Tab) => void }) {
  const { data, error } = useAdmin<Summary>('/summary')
  const csv = useAction()
  if (error) return <Notice tone="bad">{error}</Notice>
  if (!data) return <p>Loading…</p>
  const { counts, ledger, categories } = data
  const all: [number, string, Tab][] = [
    [counts.neft_waiting, 'Bank transfers to check', 'Orders'],
    [counts.orders_flagged, 'Orders that need attention', 'Orders'],
    [counts.whatsapp_failed, 'WhatsApp passes not delivered', 'Orders'],
    [counts.size_swaps, 'Runners who need another T-shirt size', 'T-shirts'],
    [counts.volunteers_waiting, 'Volunteers to approve', 'Volunteers'],
  ]
  const todo = all.filter(([n]) => n > 0)
  const tiles = [
    ['Paid runners', counts.runners.toLocaleString('en-IN')], ['Kits collected', counts.kits_collected.toLocaleString('en-IN')],
    ['Registration income', inr(ledger.registration_income)], [ledger.net_cash < 0 ? 'Cash deficit' : 'Cash surplus', inr(ledger.net_cash)],
  ]
  return (
    <div className="space-y-6">
      <section>
        <h2 className="mb-2 text-2xl">To do</h2>
        {todo.length ? (
          <ul className="panel divide-y divide-line py-0">
            {todo.map(([n, text, tab]) => (
              <li key={text} className="flex items-center justify-between gap-3 py-2">
                <span>{text}: <strong className="tabular-nums">{n}</strong></span>
                <button className="btn-plain btn-small" onClick={() => go(tab)}>Open {tab}</button>
              </li>
            ))}
          </ul>
        ) : <p className="panel">Nothing is waiting for you.</p>}
      </section>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(([label, value]) => <div key={label} className="flex flex-col-reverse justify-end border-l-4 border-track py-1 pl-3"><dt className="text-sm text-muted">{label}</dt><dd className="figure text-4xl">{value}</dd></div>)}
      </dl>
      <section className="panel overflow-x-auto">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-2xl">Places</h2>
          <button className="btn-plain btn-small" disabled={csv.busy} onClick={() => void csv.run(downloadCsv)}>Download runner list (CSV)</button>
        </div>
        {csv.error && <Notice tone="bad">{csv.error}</Notice>}
        <table className="w-full tabular-nums">
          <thead><tr className="border-b border-ink text-left"><th className="py-2">Category</th><th className="text-right">Bibs</th><th className="text-right">Sold</th><th className="text-right">Left</th></tr></thead>
          <tbody>
            {categories.map((c) => (
              <tr key={c.code} className="border-b border-line">
                <td className="py-2">{c.code} {c.title}</td><td className="text-right">{c.bibs}</td><td className="text-right">{c.assigned}</td><td className="text-right font-bold">{c.bibs - c.assigned}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  )
}
