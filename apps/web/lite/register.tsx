/** @jsxImportSource preact */
import {
  cleanName, cleanPhone, GROUP_MAX, GROUP_MIN, orderTotal, rupees, runnerKey, sizeShortages, validateRunner,
  type FieldErrors, type OrderType, type PublicConfig, type Runner,
} from '@marathon/shared'
import { useEffect, useRef, useState } from 'preact/hooks'
import { blankDraft, blankRunner, clearDraft, loadDraft, saveDraft, uuid, type Draft } from './draft'
import { Field, Problem, RunnerFields, StepTitle, TextField } from './fields'
import { checkout, loadCheckout, post, readExcel, RequestError, type CreatedOrder } from './submit'

const TYPES: [OrderType, string][] = [['INDIVIDUAL', 'Just me'], ['GROUP', 'Family / friends'], ['INSTITUTION', 'School / company']]
const KINDS: [string, string][] = [['SCHOOL', 'School'], ['COLLEGE', 'College'], ['CORPORATE', 'Company'], ['OTHER', 'Other']]

interface Errors { payer: Record<string, string>; institution: Record<string, string>; runners: FieldErrors[]; bulk?: string }
const noErrors: Errors = { payer: {}, institution: {}, runners: [] }

const runnersOf = (d: Draft): Runner[] => (d.type === 'INDIVIDUAL' ? [d.solo] : d.type === 'GROUP' ? d.group : d.bulk?.runners ?? [])

function validate(d: Draft, config: PublicConfig): Errors | null {
  const e: Errors = { payer: {}, institution: {}, runners: [] }
  if (!cleanPhone(d.payer.phone)) e.payer.phone = 'Enter a 10-digit mobile number'
  if (d.payer.email && !/^\S+@\S+\.\S+$/.test(d.payer.email)) e.payer.email = 'Check the email address'
  if (d.type !== 'INDIVIDUAL' && cleanName(d.payer.name).length < 2) e.payer.name = 'Enter your name'
  if (d.type === 'INSTITUTION') {
    if (d.institution.name.trim().length < 2) e.institution.name = 'Enter the name'
    if (!d.institution.kind) e.institution.kind = 'Choose the type'
    if (d.institution.gstin && !/^[0-9A-Za-z]{15}$/.test(d.institution.gstin.trim())) e.institution.gstin = 'A GSTIN has 15 characters'
    if (!d.bulk) e.bulk = 'Choose the filled Excel file'
    else if (!d.bulk.runners.length) e.bulk = 'No row in this file can be registered. Correct it and choose it again'
    else if (d.bulk.shortages.length) e.bulk = 'Change the T-shirt sizes that are short, then choose the file again'
  } else {
    const list = runnersOf(d)
    e.runners = list.map((r) => validateRunner(r, config))
    const seen = new Set<string>()
    list.forEach((r, i) => {
      if (r.full_name && seen.has(runnerKey(r))) e.runners[i]!.full_name = 'This runner is already in the list'
      seen.add(runnerKey(r))
    })
    for (const s of sizeShortages(list, config.stock)) {
      const i = list.findLastIndex?.((r) => r.tshirt_size === s.size) ?? 0
      e.runners[i]!.tshirt_size ??= `Only ${s.available} left in ${s.size}`
    }
  }
  const bad = e.bulk || [e.payer, e.institution, ...e.runners].some((o) => Object.keys(o).length)
  return bad ? e : null
}

/** Exactly what is sent, minus the idempotency key. */
const orderBody = (d: Draft, method: 'RAZORPAY' | 'NEFT') => ({
  order_type: d.type,
  payment_method: method,
  payer: {
    name: cleanName(d.type === 'INDIVIDUAL' ? d.solo.full_name : d.payer.name), phone: cleanPhone(d.payer.phone)!, email: d.payer.email.trim(),
  },
  institution: d.type === 'INSTITUTION' ? d.institution : null,
  participants: runnersOf(d).map((r) => ({ ...r, full_name: cleanName(r.full_name) })),
})

export function Register({ initialConfig, api }: { initialConfig: PublicConfig | null; api: string }) {
  const [config, setConfig] = useState(initialConfig)
  const [draft, setDraft] = useState<Draft>(blankDraft)
  const [ready, setReady] = useState(false) // false until this script runs; the server sends the form disabled
  const [errors, setErrors] = useState<Errors>(noErrors)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const latest = useRef(draft)
  latest.current = draft
  const sending = useRef(false) // state updates too late to stop two taps in the same instant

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

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }))
  const setPayer = (patch: Partial<Draft['payer']>) => setDraft((d) => ({ ...d, payer: { ...d.payer, ...patch } }))
  const setInstitution = (patch: Partial<Draft['institution']>) => setDraft((d) => ({ ...d, institution: { ...d.institution, ...patch } }))
  const setGroup = (i: number, patch: Partial<Runner>) =>
    setDraft((d) => ({ ...d, group: d.group.map((r, j) => (j === i ? { ...r, ...patch } : r)) }))

  if (!config) return (
    <div class="p-4">
      <p class="mb-3">{notice || 'Loading race details…'}</p>
      {notice && <button class="btn" onClick={() => { setNotice(''); void fetchConfig() }}>Try again</button>}
    </div>
  )
  if (!config.registration_open) return <p class="panel m-4">Registration is closed. See you at the start line.</p>

  async function chooseFile(file: File | undefined) {
    if (!file || !config) return
    setBusy('Checking the Excel file…')
    setNotice('')
    setErrors(noErrors)
    set({ bulk: null })
    try {
      const bulk = await readExcel(file, config, api)
      set({ bulk })
    } catch (e) {
      setErrors({ ...noErrors, bulk: (e as Error).message })
    }
    setBusy('')
  }

  async function submit(method: 'RAZORPAY' | 'NEFT') {
    if (sending.current || busy || !config) return
    setNotice('')
    const found = validate(draft, config)
    setErrors(found ?? noErrors)
    if (found) {
      setNotice('Correct the fields marked in red.')
      setTimeout(() => {
        const first = document.querySelector('[aria-invalid="true"], .text-alarm')
        first?.scrollIntoView({ block: 'center' })
        if (first instanceof HTMLElement) first.focus({ preventScroll: true })
      })
      return
    }

    sending.current = true
    const body = orderBody(draft, method)
    const text = JSON.stringify(body)
    // Same details = same key, so a second press, or one after a reload, finds the first order.
    let key = draft.attempt?.body === text ? draft.attempt.key : uuid()
    const remember = () => { const d = { ...latest.current, attempt: { key, body: text } }; saveDraft(d); setDraft(d) }
    remember()
    setBusy('Saving your registration…')
    try {
      const send = () => post<CreatedOrder>(`${api}/orders`, { ...body, idempotency_key: key }, () => setBusy('Slow network. Trying again…'))
      let order = await send()
      if (order.status === 'EXPIRED' || order.status === 'REJECTED') {
        key = uuid()
        remember()
        order = await send()
      }
      const finished = order.status !== 'PENDING_PAYMENT' || (setBusy('Opening payment…'), await checkout(order, body.payer, config.event_name, api))
      if (finished) {
        clearDraft()
        latest.current = blankDraft()
        location.href = `/order/${order.id}`
        return
      }
      setNotice('Payment was not completed. Your details are saved. Press Pay to try again.')
    } catch (e) {
      const names = e instanceof RequestError && e.code === 'DUPLICATE_RUNNER' && Array.isArray(e.detail) ? `: ${e.detail.join(', ')}` : ''
      setNotice((e as Error).message + names)
      if (e instanceof RequestError && e.status === 409) void fetchConfig() // stock or places changed
    }
    sending.current = false
    setBusy('')
  }

  const runners = runnersOf(draft)
  const total = orderTotal(runners, config.categories)

  return (
    <form class="pb-36 lg:mx-auto lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-7 lg:px-4 lg:pb-12" noValidate onSubmit={(e) => { e.preventDefault(); void submit('RAZORPAY') }} onFocusCapture={() => { loadCheckout().catch(() => {}) }}>
      <fieldset disabled={!ready || !!busy} class="contents">
        <div class="mx-auto w-full max-w-xl px-4 lg:max-w-none lg:px-0">
          <div role="radiogroup" aria-label="Who is registering" class="my-4 grid grid-cols-3 gap-1 rounded-xl border border-line bg-card p-1">
            {TYPES.map(([type, label]) => (
              <button key={type} type="button" role="radio" aria-checked={draft.type === type}
                class={`min-h-12 rounded-md px-1 text-sm leading-tight font-bold ${draft.type === type ? 'bg-ink text-paper' : 'text-muted'}`}
                onClick={() => { set({ type }); setErrors(noErrors); setNotice('') }}>{label}</button>
            ))}
          </div>

          {draft.type === 'INDIVIDUAL' && (
            <><section class="panel mb-4">
              <StepTitle n={1}>Your race</StepTitle>
              <RunnerFields key="solo" id="r0" runner={draft.solo} errors={errors.runners[0] ?? {}} config={config}
                onChange={(patch) => setDraft((d) => ({ ...d, solo: { ...d.solo, ...patch } }))} />
            </section>
            <section class="panel">
              <StepTitle n={2}>Where to send your pass</StepTitle>
              <ContactFields draft={draft} errors={errors} setPayer={setPayer} />
            </section></>
          )}

          {draft.type === 'GROUP' && (
            <>
              <section class="panel mb-4">
                <StepTitle n={1}>Your details</StepTitle>
                <p class="mb-3 text-muted">You pay once. The pass for everyone comes to your WhatsApp.</p>
                <TextField id="p-name" label="Your name" value={draft.payer.name} error={errors.payer.name} autoComplete="name" onInput={(name) => setPayer({ name })} />
                <ContactFields draft={draft} errors={errors} setPayer={setPayer} />
              </section>
              {draft.group.map((r, i) => (
                <section key={i} class="panel mb-4">
                  <div class="flex items-start justify-between">
                    <StepTitle n={i + 2}>Runner {i + 1}</StepTitle>
                    {draft.group.length > GROUP_MIN && (
                      <button type="button" class="min-h-10 px-2 font-semibold text-alarm underline"
                        onClick={() => { set({ group: draft.group.filter((_, j) => j !== i) }); setErrors(noErrors) }}>Remove</button>
                    )}
                  </div>
                  <RunnerFields id={`r${i}`} runner={r} errors={errors.runners[i] ?? {}} config={config} onChange={(patch) => setGroup(i, patch)} />
                </section>
              ))}
              {draft.group.length < GROUP_MAX
                ? <button type="button" class="btn-plain w-full" onClick={() => set({ group: [...draft.group, { ...blankRunner(), category_code: draft.group.at(-1)!.category_code }] })}>Add another runner</button>
                : <p class="text-muted">A group can have up to {GROUP_MAX} runners. Make a second registration for more.</p>}
            </>
          )}

          {draft.type === 'INSTITUTION' && (
            <>
              <section class="panel mb-4">
                <StepTitle n={1}>Institution</StepTitle>
                <TextField id="i-name" label="School, college or company name" value={draft.institution.name} error={errors.institution.name}
                  autoComplete="organization" onInput={(name) => setInstitution({ name })} />
                <Field id="i-kind" label="Type" error={errors.institution.kind}>
                  <select id="i-kind" class="field" value={draft.institution.kind} aria-invalid={errors.institution.kind ? 'true' : undefined}
                    onChange={(e) => setInstitution({ kind: e.currentTarget.value })}>
                    <option value="">Choose</option>
                    {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
                <TextField id="p-name" label="Contact person" value={draft.payer.name} error={errors.payer.name} autoComplete="name" onInput={(name) => setPayer({ name })} />
                <ContactFields draft={draft} errors={errors} setPayer={setPayer} />
                <TextField id="i-address" label="Address for the invoice" hint="(optional)" value={draft.institution.address} autoComplete="street-address" maxLength={500} onInput={(address) => setInstitution({ address })} />
                <TextField id="i-gstin" label="GSTIN" hint="(optional)" value={draft.institution.gstin} error={errors.institution.gstin} autoComplete="off" maxLength={15} onInput={(gstin) => setInstitution({ gstin })} />
              </section>
              <section class="panel">
                <StepTitle n={2}>Runner list</StepTitle>
                <p class="mb-3"><a class="font-semibold text-link underline" href={`${api}/public/bulk/template.xlsx`}>Download the Excel template</a>, fill one row per runner, then choose the file here. You will see any mistakes before you pay.</p>
                <Field id="i-file" label="Filled Excel file" error={errors.bulk}>
                  <input id="i-file" type="file" class="field py-2.5" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    aria-invalid={errors.bulk ? 'true' : undefined}
                    onChange={(e) => { const input = e.currentTarget; void chooseFile(input.files?.[0]).then(() => { input.value = '' }) }} />
                </Field>
                <p class="text-sm text-muted">Aadhaar numbers are cut to the last 4 digits on this device. The full numbers are not sent.</p>
                {draft.bulk && <BulkReportView bulk={draft.bulk} config={config} />}
              </section>
            </>
          )}

          <button type="button" class="mt-4 min-h-10 text-sm font-semibold text-muted underline"
            onClick={() => { if (confirm('Clear everything you typed on this page?')) { clearDraft(); setDraft({ ...blankDraft(), type: draft.type }); setErrors(noErrors); setNotice('') } }}>
            Clear this form
          </button>
        </div>

        <div class="fixed inset-x-0 bottom-0 z-10 bg-night text-[#f1efec] lg:sticky lg:top-5 lg:mt-4 lg:self-start lg:rounded-xl">
          <div class="mx-auto max-w-xl px-4 py-3 lg:p-6">
            <p role="status" aria-live="polite" class={busy || notice ? `mb-2 font-semibold ${notice && !busy ? 'text-[#ffb3a8]' : ''}` : 'sr-only'}>{busy || notice}</p>
            <div class="flex items-center gap-3 lg:flex-col lg:items-stretch">
              <p class="flex-1 leading-tight"><span class="figure block text-4xl text-acc lg:mb-2 lg:text-6xl">{rupees(total)}</span>
                <span class="text-sm opacity-75">{runners.length} {runners.length === 1 ? 'runner' : 'runners'}</span></p>
              {draft.type === 'INSTITUTION' && <button type="button" class="btn-plain border-white! px-3! text-white! hover:bg-white/10!" onClick={() => void submit('NEFT')}>Get invoice (NEFT)</button>}
              <button type="submit" class="btn-acc">{ready ? 'Pay' : 'Loading…'}</button>
            </div>
          </div>
        </div>
      </fieldset>
    </form>
  )
}

function ContactFields({ draft, errors, setPayer }: { draft: Draft; errors: Errors; setPayer: (p: Partial<Draft['payer']>) => void }) {
  return (
    <>
      <TextField id="p-phone" label="WhatsApp number" hint="(the pass is sent here)" type="tel" inputMode="tel" autoComplete="tel-national" maxLength={16}
        value={draft.payer.phone} error={errors.payer.phone} onInput={(phone) => setPayer({ phone })} />
      <TextField id="p-email" label="Email" hint="(optional)" type="email" inputMode="email" autoComplete="email"
        value={draft.payer.email} error={errors.payer.email} onInput={(email) => setPayer({ email })} />
    </>
  )
}

function BulkReportView({ bulk, config }: { bulk: NonNullable<Draft['bulk']>; config: PublicConfig }) {
  return (
    <div class="mt-4" aria-live="polite">
      <h3 class="font-bold break-words">{bulk.fileName}</h3>
      <p class="my-2 rounded-lg border-l-4 border-ink bg-paper px-3 py-2"><strong>{bulk.runners.length}</strong> ready to register, {rupees(orderTotal(bulk.runners, config.categories))}</p>
      {bulk.shortages.length > 0 && (
        <div class="my-2 rounded-md bg-alarm-bg px-3 py-2">
          <p class="font-bold">Not enough T-shirts</p>
          <ul>{bulk.shortages.map((s) => <li key={s.size}>{s.size}: you need {s.requested}, {s.available} left</li>)}</ul>
        </div>
      )}
      {bulk.problems.length > 0 && (
        <div class="my-2 rounded-md bg-caution-bg px-3 py-2">
          <p class="font-bold">{bulk.problems.length} {bulk.problems.length === 1 ? 'row needs' : 'rows need'} correction</p>
          <p class="mb-2">These rows will not be registered. Correct them in Excel and choose the file again, or continue without them.</p>
          <ul class="max-h-72 overflow-auto">
            {bulk.problems.map((p) => <li key={p.row} class="border-t border-current/15 py-1.5"><strong>Row {p.row}:</strong> {p.errors.join('. ')}</li>)}
          </ul>
        </div>
      )}
      <Problem />
    </div>
  )
}
