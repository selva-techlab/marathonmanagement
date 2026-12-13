'use client'
import { cleanPhone, type ExpoRunner, type VolunteerRole } from '@marathon/shared'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiFailure } from '@/lib/api'
import { findByCode, findGroup, overview, search, sync, wipe } from '@/lib/expo-db'
import { Handover, type Duty } from './handover'
import { QrScanner } from './qr-scanner'
import { Labelled, Notice } from './ui'

interface Session { token: string; volunteer: { id: string; full_name: string; role: VolunteerRole } }
const SESSION = 'expo-session'
const DUTY = 'expo-duty'

const read = <T,>(key: string): T | null => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null }
}

export function ExpoApp() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  useEffect(() => {
    setSession(read<Session>(SESSION))
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) void keepOffline()
  }, [])

  const signedIn = (s: Session) => { localStorage.setItem(SESSION, JSON.stringify(s)); setSession(s) }
  if (session === undefined) return null
  if (!session) return <SignIn onDone={signedIn} />
  return <Counter key={session.volunteer.id} session={session} onSignIn={signedIn}
    onSignOut={() => { localStorage.removeItem(SESSION); localStorage.removeItem(DUTY); setSession(null) }} />
}

/** Makes this page, including the QR reader loaded on demand, open without a signal. */
async function keepOffline() {
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/volunteer/' })
    const { active } = await navigator.serviceWorker.ready
    await import('html5-qrcode')
    const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.includes('/_next/static/'))
    active?.postMessage({ type: 'cache', urls })
    await navigator.storage?.persist?.()
  } catch (e) { console.warn('Offline mode is not available', e) }
}

function SignIn({ onDone, note }: { onDone: (s: Session) => void; note?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const phone = cleanPhone(String(form.get('phone')))
    if (!phone) return setError('Enter your 10-digit mobile number.')
    setBusy(true)
    setError('')
    try { onDone(await api<Session>('/volunteers/login', { body: { phone, pin: form.get('pin') } })) }
    catch (err) { setError((err as Error).message) }
    setBusy(false)
  }
  return (
    <main className="mx-auto max-w-md px-4 py-8">
      <h1 className="mb-2 text-4xl">Expo scanner</h1>
      <p className="mb-5">{note ?? 'Sign in once while you have internet. After that, the scanner also works without a signal.'}</p>
      <form onSubmit={submit} className="panel space-y-4">
        <Labelled label="Mobile number"><input name="phone" type="tel" className="field" required autoComplete="username" /></Labelled>
        <Labelled label="6-digit PIN"><input name="pin" type="password" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" className="field" required autoComplete="current-password" /></Labelled>
        {error && <Notice tone="bad">{error}</Notice>}
        <button className="btn w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p className="mt-5">New here? <a className="font-semibold text-link underline" href="/volunteer">Register as a volunteer</a></p>
    </main>
  )
}

type Info = Awaited<ReturnType<typeof overview>>
type Message = { tone: 'ok' | 'bad' | 'warn'; text: string }

function Counter({ session, onSignIn, onSignOut }: { session: Session; onSignIn: (s: Session) => void; onSignOut: () => void }) {
  const { token, volunteer } = session
  const [info, setInfo] = useState<Info | null>(null)
  const [link, setLink] = useState<'syncing' | 'online' | 'offline' | 'signed-out'>('syncing')
  const [found, setFound] = useState<ExpoRunner[] | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [duty, setDuty] = useState<Duty>(() => read<Duty>(DUTY) ?? { bib: volunteer.role === 'BIB_COUNTER', shirt: volunteer.role === 'TSHIRT_COUNTER' })
  const changeDuty = (d: Duty) => { setDuty(d); localStorage.setItem(DUTY, JSON.stringify(d)) }

  const refresh = useCallback(() => overview().then(setInfo), [])
  const runSync = useCallback(async () => {
    try {
      const { conflicts } = await sync(token)
      setLink('online')
      if (conflicts.length) setMessage({ tone: 'warn', text: `Already served at another counter: ${conflicts.join(', ')}. Tell an organiser.` })
    } catch (e) {
      // Nothing is lost: unsent handovers stay in the queue.
      setLink(e instanceof ApiFailure && (e.status === 401 || e.status === 403) ? 'signed-out' : 'offline')
    }
    await refresh()
  }, [token, refresh])

  useEffect(() => {
    void refresh().then(runSync)
    const timer = setInterval(runSync, 30_000)
    addEventListener('online', runSync)
    return () => { clearInterval(timer); removeEventListener('online', runSync) }
  }, [refresh, runSync])

  // The pass is often still in front of the camera after a handover. Do not reopen it at once.
  const last = useRef({ code: '', ignoreUntil: 0 })
  const onCode = async (text: string) => {
    if (text === last.current.code && Date.now() < last.current.ignoreUntil) return
    last.current = { code: text, ignoreUntil: Date.now() + 3000 }
    const list = await findByCode(text)
    navigator.vibrate?.(80)
    setMessage(list.length ? null : { tone: 'bad', text: 'This QR code is not in the list on this phone. If the runner paid just now, sync and scan again.' })
    if (list.length) setFound(list)
  }

  async function signOut() {
    if (info?.pending && !confirm(`${info.pending} handovers have not been sent yet and will be lost. Sign out anyway?`)) return
    await wipe()
    onSignOut()
  }

  if (link === 'signed-out') return (
    <SignIn note={`Sign in again to keep syncing. ${info?.pending ?? 0} unsent handovers are safe on this phone.`}
      onDone={(s) => { setLink('syncing'); onSignIn(s) }} />
  )

  return (
    <main className="mx-auto max-w-md px-4 pb-10">
      <header className="-mx-4 mb-4 border-b-[3px] border-acc bg-track px-4 py-3 text-white sm:rounded-b-xl">
        <div className="flex items-center justify-between gap-3">
          <h1 className="flex items-center gap-2 text-2xl"><img src="/icon.svg" alt="" width={32} height={32} />Kit counter</h1>
          <button className="min-h-10 text-sm underline" onClick={signOut}>Sign out</button>
        </div>
        <p className="text-sm" role="status">
          {{ online: 'Online', offline: 'Offline, still working', syncing: 'Syncing…' }[link]}
          {info && `, ${info.runners} runners on this phone`}
          {!!info?.pending && `, ${info.pending} to send`}
        </p>
      </header>

      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {info?.runners === 0 && link !== 'syncing' && (
        <Notice tone="warn">No runners on this phone yet. Connect to the internet once to download the list.</Notice>
      )}

      <QrScanner paused={!!found} onCode={onCode} />

      {found ? (
        <Handover key={found.map((r) => r.id).join()} runners={found} duty={duty} stock={info?.stock ?? []}
          onGroup={async () => setFound(await findGroup(found[0]!.master_token))}
          onClose={(text) => { last.current.ignoreUntil = Date.now() + 5000; setFound(null); setMessage(text ? { tone: 'ok', text } : null); void refresh().then(runSync) }} />
      ) : (
        <>
          <Find onPick={(r) => { setMessage(null); setFound([r]) }} />
          <fieldset className="mt-5">
            <legend className="font-semibold">This counter hands over</legend>
            <div className="flex gap-6">
              {([['bib', 'Bibs'], ['shirt', 'T-shirts']] as const).map(([k, label]) => (
                <label key={k} className="flex min-h-12 items-center gap-2">
                  <input type="checkbox" className="size-5" checked={duty[k]} onChange={(e) => changeDuty({ ...duty, [k]: e.target.checked })} />{label}
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn-plain mt-2" onClick={runSync}>Sync now</button>
          {info?.syncedAt && <p className="mt-2 text-sm text-muted">Last synced {new Date(info.syncedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</p>}
        </>
      )}
    </main>
  )
}

function Find({ onPick }: { onPick: (r: ExpoRunner) => void }) {
  const [text, setText] = useState('')
  const [results, setResults] = useState<ExpoRunner[] | null>(null)
  useEffect(() => {
    let stale = false
    const t = setTimeout(() => void search(text).then((r) => { if (!stale) setResults(text.trim().length < 2 ? null : r) }), 200)
    return () => { stale = true; clearTimeout(t) }
  }, [text])
  return (
    <section className="mt-5">
      <Labelled label="No QR code? Find by bib, order number or name">
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </Labelled>
      <ul className="mt-2">
        {results?.map((r) => (
          <li key={r.id}>
            <button className="flex min-h-12 w-full items-center gap-3 border-b border-line py-2 text-left" onClick={() => onPick(r)}>
              <strong className="w-16 tabular-nums">{r.bib_number ?? 'No bib'}</strong><span className="flex-1">{r.full_name}</span><span className="text-muted">{r.category_code}</span>
            </button>
          </li>
        ))}
        {results?.length === 0 && <li className="py-2 text-muted">No runner found. Check the spelling, or try the bib number.</li>}
      </ul>
    </section>
  )
}
