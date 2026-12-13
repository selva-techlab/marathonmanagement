/** @jsxImportSource preact */
import {
  AADHAAR_TAKEN, aadhaarProblem, cleanAadhaar, cleanName, cleanPhone, GROUP_MAX, orderTotal, rupees, sizeShortages, validateRunner,
  type FieldErrors, type PublicConfig, type Runner,
} from '@marathon/shared'
import { useEffect, useRef, useState } from 'preact/hooks'
import { blankDraft, blankRunner, clearDraft, loadDraft, saveDraft, uuid, type Draft, type Participant } from './draft'
import { longDate } from './format'
import { Problem, RunnerFields, StepTitle, TextField } from './fields'
import { checkout, isRegistered, loadCheckout, post, RequestError, type CreatedOrder } from './submit'

interface Errors { contact: Record<string, string>; runners: FieldErrors[]; consent?: string }
const noErrors: Errors = { contact: {}, runners: [] }

const fullRunner = (d: Draft, r: Participant): Runner =>
  ({ ...r, full_name: cleanName(r.full_name), aadhaar: cleanAadhaar(r.aadhaar), emergency_name: cleanName(d.emergency.name), emergency_phone: d.emergency.phone })

function validate(d: Draft, consent: boolean, taken: Set<string>, config: PublicConfig): Errors | null {
  const e: Errors = { contact: {}, runners: [] }
  if (!cleanPhone(d.payer.phone)) e.contact.phone = 'Enter a 10-digit mobile number'
  if (d.payer.email && !/^\S+@\S+\.\S+$/.test(d.payer.email)) e.contact.email = 'Check the email address'
  const list = d.runners.map((r) => fullRunner(d, r)), seen = new Set<string>()
  e.runners = list.map((r) => {
    const { emergency_name, emergency_phone, ...rest } = validateRunner(r, config)
    if (emergency_name) e.contact.emergency_name = emergency_name
    if (emergency_phone) e.contact.emergency_phone = emergency_phone
    if (!rest.aadhaar && taken.has(r.aadhaar)) rest.aadhaar = AADHAAR_TAKEN
    if (!rest.aadhaar && seen.has(r.aadhaar)) rest.aadhaar = 'Each participant needs their own Aadhaar number'
    seen.add(r.aadhaar)
    return rest
  })
  for (const s of sizeShortages(list, config.stock)) {
    const i = list.map((r) => r.tshirt_size).lastIndexOf(s.size)
    if (s.size) e.runners[i]!.tshirt_size ??= `Only ${s.available} left in ${s.size}`
  }
  if (!consent) e.consent = 'Tick this box to continue'
  return e.consent || [e.contact, ...e.runners].some((o) => Object.keys(o).length) ? e : null
}

export function Register({ initialConfig, api }: { initialConfig: PublicConfig | null; api: string }) {
  const [config, setConfig] = useState(initialConfig)
  const [draft, setDraft] = useState<Draft>(blankDraft)
  const [consent, setConsent] = useState(false)
  const [taken, setTaken] = useState(() => new Set<string>()) // Aadhaar numbers the server says are registered
  const [ready, setReady] = useState(false) // false until this script runs; the server sends the form disabled
  const [errors, setErrors] = useState<Errors>(noErrors)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const latest = useRef(draft)
  latest.current = draft
  const sending = useRef(false) // state updates too late to stop two taps in the same instant
  const attempt = useRef<{ key: string; body: string } | null>(null)

  useEffect(() => {
    const saved = loadDraft()
    if (saved) setDraft(saved)
    setReady(true)
    const save = () => saveDraft(latest.current)
    addEventListener('pagehide', save)
    return () => removeEventListener('pagehide', save)
  }, [])

  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => saveDraft(draft), 400)
    return () => clearTimeout(t)
  }, [draft, ready])

  const fetchConfig = () => fetch(`${api}/public/config`).then((r) => (r.ok ? r.json() : Promise.reject())).then(setConfig)
    .catch(() => setNotice('Could not load the race details. Check the internet connection.'))
  useEffect(() => { if (!initialConfig) void fetchConfig() }, [])

  const setPayer = (patch: Partial<Draft['payer']>) => setDraft((d) => ({ ...d, payer: { ...d.payer, ...patch } }))
  const setEmergency = (patch: Partial<Draft['emergency']>) => setDraft((d) => ({ ...d, emergency: { ...d.emergency, ...patch } }))
  const setRunner = (i: number, patch: Partial<Participant>) => {
    setDraft((d) => ({ ...d, runners: d.runners.map((r, j) => (j === i ? { ...r, ...patch } : r)) }))
    setErrors((e) => ({ ...e, runners: e.runners.map((r, j) => (j === i ? Object.fromEntries(Object.entries(r).filter(([k]) => !(k in patch))) : r)) }))
  }
  const runnerError = (i: number, patch: FieldErrors) =>
    setErrors((e) => ({ ...e, runners: latest.current.runners.map((_, j) => (j === i ? { ...e.runners[j], ...patch } : e.runners[j] ?? {})) }))

  /** Runs when the field is left, so a mistake or a duplicate shows long before payment. */
  async function checkAadhaar(i: number, value: string) {
    const number = cleanAadhaar(value)
    if (!number) return
    const problem = aadhaarProblem(number) ?? (latest.current.runners.some((r, j) => j !== i && cleanAadhaar(r.aadhaar) === number)
      ? 'Each participant needs their own Aadhaar number' : null)
    if (problem) return runnerError(i, { aadhaar: problem })
    // No answer (offline, rate limit) is not an error here: the server checks again before payment.
    if (!(await isRegistered(number, api))) return
    setTaken((t) => new Set(t).add(number))
    if (cleanAadhaar(latest.current.runners[i]?.aadhaar) === number) runnerError(i, { aadhaar: AADHAAR_TAKEN })
  }

  if (!config) return (
    <div class="p-4">
      <p class="mb-3">{notice || 'Loading race details…'}</p>
      {notice && <button class="btn" onClick={() => { setNotice(''); void fetchConfig() }}>Try again</button>}
    </div>
  )
  if (!config.registration_open) {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    return <p class="panel mx-auto my-6 max-w-xl">{config.registration_opens && config.registration_opens > today
      ? `Registration opens on ${longDate(config.registration_opens)}.` : 'Registration is closed. See you at the start line.'}</p>
  }

  function showErrors(found: Errors, text: string) {
    setErrors(found)
    setNotice(text)
    setTimeout(() => {
      const first = document.querySelector('[aria-invalid="true"], .text-alarm')
      first?.scrollIntoView({ block: 'center' })
      if (first instanceof HTMLElement) first.focus({ preventScroll: true })
    })
  }

  async function submit() {
    if (sending.current || busy || !config) return
    setNotice('')
    const found = validate(draft, consent, taken, config)
    if (found) return showErrors(found, 'Correct the fields marked in red.')
    setErrors(noErrors)

    sending.current = true
    const participants = draft.runners.map((r) => fullRunner(draft, r))
    const payer = { name: participants[0]!.full_name, phone: cleanPhone(draft.payer.phone)!, email: draft.payer.email.trim() }
    const body = { payer, consent, participants }
    const text = JSON.stringify(body)
    // Same details = same key, so pressing Pay again finds the first order instead of making another.
    if (attempt.current?.body !== text) attempt.current = { key: uuid(), body: text }
    setBusy('Saving your registration…')
    try {
      const send = () => post<CreatedOrder>(`${api}/orders`, { ...body, idempotency_key: attempt.current!.key }, () => setBusy('Slow network. Trying again…'))
      let order = await send()
      if (order.status === 'EXPIRED' || order.status === 'REJECTED') {
        attempt.current = { key: uuid(), body: text }
        order = await send()
      }
      const finished = order.status !== 'PENDING_PAYMENT' || (setBusy('Opening payment…'), await checkout(order, payer, config.event_name, api))
      if (finished) {
        clearDraft()
        latest.current = blankDraft()
        location.href = `/order/${order.id}`
        return
      }
      setNotice('Payment was not completed. Your details are saved. Press Pay to try again.')
    } catch (e) {
      const code = e instanceof RequestError ? e.code : ''
      const names = e instanceof RequestError && Array.isArray(e.detail) ? (e.detail as unknown[]) : []
      if (code === 'DUPLICATE_AADHAAR' || code === 'AADHAAR_IN_PROGRESS') {
        const message = (e as Error).message
        showErrors({ ...noErrors, runners: participants.map((p) => (names.includes(p.full_name) ? { aadhaar: message } : {})) }, message)
      } else setNotice((e as Error).message)
      if (e instanceof RequestError && e.status === 409) void fetchConfig() // stock or places changed
    }
    sending.current = false
    setBusy('')
  }

  const { runners } = draft
  const total = orderTotal(runners, config.categories)

  return (
    <form class="pb-8 lg:mx-auto lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-7 lg:px-4" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} onFocusCapture={() => { loadCheckout().catch(() => {}) }}>
      <fieldset disabled={!ready || !!busy} class="contents">
        <div class="mx-auto mt-5 w-full max-w-xl px-4 lg:max-w-none lg:px-0">
          {runners.map((r, i) => (
            <section key={i} class="panel mb-4">
              <div class="flex items-start justify-between">
                <StepTitle n={i + 1}>{runners.length > 1 ? `Participant ${i + 1}` : 'Participant'}</StepTitle>
                {runners.length > 1 && (
                  <button type="button" class="min-h-10 px-2 font-semibold text-alarm underline" aria-label={`Remove participant ${i + 1}`}
                    onClick={() => { setDraft((d) => ({ ...d, runners: d.runners.filter((_, j) => j !== i) })); setErrors(noErrors) }}>Remove</button>
                )}
              </div>
              <RunnerFields id={`r${i}`} runner={r} errors={errors.runners[i] ?? {}} config={config} onChange={(patch) => setRunner(i, patch)}
                onAadhaarDone={(v) => void checkAadhaar(i, v)} />
            </section>
          ))}
          {runners.length < GROUP_MAX
            ? <button type="button" class="btn-plain w-full" onClick={() => setDraft((d) => ({ ...d, runners: [...d.runners, blankRunner()] }))}>+ Add another participant</button>
            : <p class="text-muted">One form can have up to {GROUP_MAX} participants. Submit another form for more.</p>}
          <p class="mt-2 mb-5 text-sm text-muted">Registering family? Add everyone here and pay once. Each person needs their own Aadhaar number; the mobile number is shared.</p>

          <section class="panel mb-4">
            <StepTitle n={runners.length + 1}>Contact</StepTitle>
            <TextField id="c-phone" label="Mobile number" hint="(10 digits; the pass comes here on WhatsApp)" type="tel" inputMode="tel" autoComplete="tel-national" maxLength={16}
              value={draft.payer.phone} error={errors.contact.phone} onInput={(phone) => setPayer({ phone })} />
            <TextField id="c-email" label="Email" hint="(optional)" type="email" inputMode="email" autoComplete="email"
              value={draft.payer.email} error={errors.contact.email} onInput={(email) => setPayer({ email })} />
            <TextField id="c-ename" label="Emergency contact name" hint="(someone not running)" autoComplete="off" maxLength={100}
              value={draft.emergency.name} error={errors.contact.emergency_name} onInput={(name) => setEmergency({ name })} />
            <TextField id="c-ephone" label="Emergency contact number" type="tel" inputMode="tel" autoComplete="off" maxLength={16}
              value={draft.emergency.phone} error={errors.contact.emergency_phone} onInput={(phone) => setEmergency({ phone })} />
          </section>

          <label class={`flex items-start gap-3 rounded-xl border p-4 ${errors.consent ? 'border-alarm' : 'border-line'}`}>
            <input type="checkbox" class="mt-0.5 size-6 shrink-0" checked={consent} aria-invalid={errors.consent ? 'true' : undefined}
              onChange={(e) => { setConsent(e.currentTarget.checked); setErrors((x) => ({ ...x, consent: undefined })) }} />
            <span>I consent to my Aadhaar and personal details being used only for this event’s registration and identity verification.</span>
          </label>
          <Problem text={errors.consent} />

          <button type="button" class="mt-4 min-h-10 text-sm font-semibold text-muted underline"
            onClick={() => { if (confirm('Clear everything you typed on this page?')) { clearDraft(); setDraft(blankDraft()); setConsent(false); setErrors(noErrors); setNotice('') } }}>
            Clear this form
          </button>
        </div>

        <div class="fixed inset-x-0 bottom-0 z-10 bg-night text-[#f1efec] lg:sticky lg:top-5 lg:mt-5 lg:self-start lg:rounded-xl">
          <div class="mx-auto max-w-xl px-4 py-3 lg:p-6">
            <p role="status" aria-live="polite" class={busy || notice ? `mb-2 font-semibold ${notice && !busy ? 'text-[#ffb3a8]' : ''}` : 'sr-only'}>{busy || notice}</p>
            <div class="flex items-center gap-3 lg:flex-col lg:items-stretch">
              <p class="flex-1 leading-tight"><span class="figure block text-4xl text-acc lg:mb-2 lg:text-6xl">{rupees(total)}</span>
                <span class="text-sm opacity-75">{runners.length} {runners.length === 1 ? 'participant' : 'participants'}</span></p>
              <button type="submit" class="btn-acc">{ready ? 'Pay' : 'Loading…'}</button>
            </div>
          </div>
        </div>
      </fieldset>
    </form>
  )
}
