'use client'
import { useEffect, useState, type FormEvent } from 'react'
import { api } from '@/lib/api'
import { Labelled, Notice, TopBar } from '../ui'
import { Bulk } from './bulk'
import { Dashboard } from './dashboard'
import { Ledger } from './ledger'
import { Orders } from './orders'
import { People } from './people'
import { Registrations } from './registrations'
import { RouteMaps } from './route-maps'
import { MeContext, orgApi, SESSION_ENDED, useAction, type Me } from './session'
import { Settings } from './settings'
import { Stock } from './stock'

const ADMIN_TABS = ['Dashboard', 'Registrations', 'Bulk registration', 'Orders', 'T-shirts', 'Route map', 'Expenses', 'People', 'Settings'] as const
export type Tab = (typeof ADMIN_TABS)[number]
const VOLUNTEER_TABS: Tab[] = ['Dashboard', 'Registrations']
const SCREENS: Record<Tab, (p: { go: (t: Tab) => void }) => React.ReactNode> = {
  Dashboard, Registrations, 'Bulk registration': Bulk, Orders, 'T-shirts': Stock, 'Route map': RouteMaps, Expenses: Ledger, People, Settings,
}

export function OrganiserApp() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [tab, setTab] = useState<Tab>('Dashboard')
  const [offline, setOffline] = useState('')
  const check = () => {
    setOffline('')
    api<Me>('/organiser/me', { cookies: true }).then(setMe, (e) => (e.status === 401 ? setMe(null) : setOffline(e.message)))
  }
  useEffect(() => {
    check()
    const ended = () => setMe(null)
    addEventListener(SESSION_ENDED, ended)
    return () => removeEventListener(SESSION_ENDED, ended)
  }, [])

  if (offline) return <main className="mx-auto max-w-md px-4 py-12"><Notice tone="bad">{offline}</Notice><button className="btn" onClick={check}>Try again</button></main>
  if (me === undefined) return null
  if (!me) return <SignIn onDone={setMe} />

  const tabs = me.role === 'ADMIN' ? ADMIN_TABS : VOLUNTEER_TABS
  const current = tabs.includes(tab) ? tab : 'Dashboard'
  const Screen = SCREENS[current]
  return (
    <MeContext.Provider value={me}>
      <TopBar title="Organiser portal">
        <span className="hidden text-sm sm:block">{me.full_name || me.email}, {me.role === 'ADMIN' ? 'Admin' : 'Volunteer'}</span>
        <button className="min-h-11 rounded-full bg-white px-4 text-sm font-semibold text-[#a8341f]"
          onClick={() => void orgApi('/logout', { method: 'POST' }).finally(() => { setMe(null); setTab('Dashboard') })}>Sign out</button>
      </TopBar>
      <div className="mx-auto max-w-7xl gap-7 px-4 py-6 xl:grid xl:grid-cols-[170px_minmax(0,1fr)]">
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b-2 border-line pb-2 xl:sticky xl:top-6 xl:mb-0 xl:flex-col xl:self-start xl:border-0 xl:pb-0" aria-label="Sections">
          {tabs.map((t) => (
            <button key={t} aria-current={current === t ? 'page' : undefined} onClick={() => setTab(t)}
              className={`min-h-11 rounded-lg px-4 text-left font-semibold whitespace-nowrap ${current === t ? 'bg-track text-white' : 'hover:bg-card'}`}>{t}</button>
          ))}
        </nav>
        <main className="min-w-0"><Screen go={setTab} /></main>
      </div>
    </MeContext.Provider>
  )
}

function SignIn({ onDone }: { onDone: (me: Me) => void }) {
  const { busy, error, run } = useAction()
  const [forgot, setForgot] = useState(false)
  const [sent, setSent] = useState(false)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      if (forgot) {
        await api('/organiser/forgot-password', { body: { email: f.get('email') } })
        setSent(true)
      } else onDone(await api<Me>('/organiser/login', { body: { email: f.get('email'), password: f.get('password') }, cookies: true }))
    })
  }
  return (
    <><TopBar title="Organiser portal"><a className="inline-flex min-h-11 items-center px-2 font-semibold hover:underline" href="/">Public site</a></TopBar>
      <main className="mx-auto max-w-md px-4 py-12">
        <h2 className="mb-5 text-4xl">{forgot ? 'Reset your password' : 'Organiser login'}</h2>
        {sent ? <Notice tone="ok">If this email belongs to an organiser, a link to set a new password is on its way. Check the spam folder too.</Notice> : (
          <form onSubmit={submit} className="panel space-y-4">
            <Labelled label="Email"><input name="email" type="email" className="field" required autoComplete="username" /></Labelled>
            {!forgot && <Labelled label="Password"><input name="password" type="password" className="field" required autoComplete="current-password" /></Labelled>}
            {error && <Notice tone="bad">{error}</Notice>}
            <button className="btn w-full" disabled={busy}>{busy ? 'Please wait…' : forgot ? 'Email me a link' : 'Sign in'}</button>
          </form>
        )}
        <button className="mt-3 min-h-11 font-semibold text-link underline" onClick={() => { setForgot(!forgot); setSent(false) }}>{forgot ? 'Back to sign in' : 'Forgot password?'}</button>
        <p className="mt-4 text-sm text-muted">Accounts are created by an Admin. There is no public sign-up.</p>
      </main></>
  )
}

/** Opened from the link in the "Forgot password" email. The token is after the #, so it never reaches a server log. */
export function ResetPassword() {
  const { busy, error, run } = useAction()
  const [token, setToken] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  useEffect(() => {
    setToken(new URLSearchParams(location.hash.slice(1)).get('access_token') ?? '')
    history.replaceState(null, '', location.pathname) // keep it out of the history and screenshots
  }, [])
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    void run(async () => {
      if (f.get('password') !== f.get('again')) throw new Error('The two passwords are different.')
      await api('/organiser/reset-password', { body: { token, password: f.get('password') } })
      setDone(true)
    })
  }
  if (token === null) return null
  return (
    <><TopBar title="Organiser portal" /><main className="mx-auto max-w-md px-4 py-12">
      <h2 className="mb-5 text-4xl">New password</h2>
      {done ? <><Notice tone="ok">Your password is changed. Sign in with the new one.</Notice><a className="btn" href="/organiser">Sign in</a></>
        : !token ? <><Notice tone="bad">This link is incomplete or has expired.</Notice><a className="btn" href="/organiser">Ask for a new link</a></> : (
          <form onSubmit={submit} className="panel space-y-4">
            <Labelled label="New password (at least 10 characters)"><input name="password" type="password" className="field" required minLength={10} maxLength={72} autoComplete="new-password" /></Labelled>
            <Labelled label="Type it again"><input name="again" type="password" className="field" required autoComplete="new-password" /></Labelled>
            {error && <Notice tone="bad">{error}</Notice>}
            <button className="btn w-full" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
          </form>
        )}
    </main></>
  )
}
