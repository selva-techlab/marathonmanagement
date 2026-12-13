/** @jsxImportSource preact */
import { ageOn, BLOOD_GROUPS, eligible, isRealDate, rupees, type Category, type FieldErrors, type PublicConfig } from '@marathon/shared'
import type { ComponentChildren } from 'preact'
import type { Participant } from './draft'

export function Field({ id, label, hint, error, children }: {
  id: string; label: string; hint?: string; error?: string; children: ComponentChildren
}) {
  return (
    <div class="mb-4">
      <label for={id} class="mb-1 block font-semibold">{label}{hint && <span class="font-normal text-muted"> {hint}</span>}</label>
      {children}
      <Problem id={`${id}-e`} text={error} />
    </div>
  )
}

export const Problem = ({ id, text }: { id?: string; text?: string }) =>
  text ? <p id={id} class="mt-1 text-sm font-semibold text-alarm">{text}</p> : null

type InputProps = {
  id: string; label: string; hint?: string; error?: string; value: string; onInput: (v: string) => void; onBlur?: (e: { currentTarget: HTMLInputElement }) => void
  min?: string; max?: string; type?: 'text' | 'tel' | 'email' | 'date'; inputMode?: 'numeric' | 'tel' | 'email' | 'text'; autoComplete?: string; maxLength?: number; placeholder?: string
}
export function TextField({ id, label, hint, error, onInput, type, ...input }: InputProps) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <input {...input} type={type as 'text'} id={id} class="field" aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-e` : undefined}
        onInput={(e) => onInput(e.currentTarget.value)} />
    </Field>
  )
}

function CategoryPicker({ id, categories, allowed, value, error, onChange }: {
  id: string; categories: Category[]; allowed: Category[]; value: string; error?: string; onChange: (v: string) => void
}) {
  return (
    <fieldset class="mb-4">
      <legend class="mb-2 font-semibold">Race category</legend>
      <div class="grid grid-cols-3 gap-2 sm:gap-3">
        {categories.map((c, i) => {
          const off = c.sold_out || !allowed.includes(c)
          return (
          <label key={c.code} class={`relative flex flex-col gap-1 rounded-xl border-2 bg-paper p-3 sm:p-4 ${
            value === c.code ? 'border-track ring-3 ring-track/25' : 'border-line'} ${off ? 'opacity-50' : ''} has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-acc`}>
            <input type="radio" name={id} id={i === 0 ? id : undefined} value={c.code} checked={value === c.code} disabled={off}
              class="sr-only" onChange={() => onChange(c.code)} />
            {value === c.code && <span class="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full bg-track"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.5 3.5L13 4.5" fill="none" stroke="#fff" stroke-width="2.5" /></svg></span>}
            <span class="figure text-3xl sm:text-[2.75rem]">{c.code}</span>
            <span class="text-xs leading-snug text-muted sm:text-sm">{c.title}<br />{c.max_age < 80 ? `${c.min_age} to ${c.max_age}` : `${c.min_age}+`} years</span>
            <span class="mt-auto text-lg font-bold">{c.sold_out ? 'Full' : rupees(c.fee_paise)}</span>
          </label>
          )
        })}
      </div>
      <Problem text={error} />
    </fieldset>
  )
}

function Chips<T extends string>({ id, legend, hint, options, value, error, onChange }: {
  id: string; legend: string; hint?: string; options: { value: T; label: string; off?: boolean }[]; value: T; error?: string; onChange: (v: T) => void
}) {
  return (
    <fieldset class="mb-4">
      <legend class="mb-1 font-semibold">{legend}{hint && <span class="font-normal text-muted"> {hint}</span>}</legend>
      <div class="flex flex-wrap gap-2">
        {options.map((o, i) => (
          <label key={o.value} class={`flex min-h-12 min-w-12 items-center justify-center rounded-lg border-2 px-3 font-semibold ${
            value === o.value ? 'border-ink bg-ink text-paper' : 'border-line bg-paper'} ${o.off ? 'text-muted line-through opacity-60' : ''} has-focus-visible:outline-3 has-focus-visible:outline-acc`}>
            <input type="radio" name={id} id={i === 0 ? id : undefined} value={o.value} checked={value === o.value} disabled={o.off} class="sr-only" onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
      <Problem text={error} />
    </fieldset>
  )
}

export function RunnerFields({ id, runner, errors, config, onChange, onAadhaarDone }: {
  id: string; runner: Participant; errors: FieldErrors; config: PublicConfig; onChange: (patch: Partial<Participant>) => void; onAadhaarDone: (v: string) => void
}) {
  const allowed = eligible(runner.dob, config)
  const setDob = (dob: string) => {
    // A distance the new age does not allow is taken back, rather than failing at payment.
    const still = eligible(dob, config).some((c) => c.code === runner.category_code)
    onChange({ dob, ...(!still && { category_code: '' }) })
  }
  const age = isRealDate(runner.dob) ? ageOn(runner.dob, config.event_date) : null
  return (
    <>
      <TextField id={`${id}-full_name`} label="Full name" hint="(as on Aadhaar)" value={runner.full_name} error={errors.full_name} maxLength={100}
        autoComplete="off" onInput={(full_name) => onChange({ full_name })} />
      <TextField id={`${id}-aadhaar`} label="Aadhaar number" hint="(12 digits)" value={runner.aadhaar} error={errors.aadhaar} inputMode="numeric" maxLength={14} autoComplete="off"
        onInput={(v) => onChange({ aadhaar: v.replace(/\D/g, '').slice(0, 12).replace(/(\d{4})(?=\d)/g, '$1 ') })} onBlur={(e) => onAadhaarDone(e.currentTarget.value)} />
      <TextField id={`${id}-dob`} label="Date of birth" type="date" value={runner.dob} error={errors.dob} min="1925-01-01" max={config.event_date} onInput={setDob} />
      {age !== null && age >= 0 && age < 110 && <p class="-mt-2 mb-4 text-sm text-muted">Age on race day: <strong class="text-ink">{age}</strong>. {allowed.length ? `Can enter ${allowed.map((c) => c.code).join(', ')}.` : 'No race is open for this age.'}</p>}
      <Chips id={`${id}-gender`} legend="Gender" value={runner.gender} error={errors.gender} onChange={(gender) => onChange({ gender })}
        options={[{ value: 'M', label: 'Male' }, { value: 'F', label: 'Female' }, { value: 'O', label: 'Other' }]} />
      <CategoryPicker id={`${id}-category_code`} categories={config.categories} allowed={allowed} value={runner.category_code} error={errors.category_code}
        onChange={(category_code) => onChange({ category_code })} />
      <Chips id={`${id}-tshirt_size`} legend="T-shirt size" value={runner.tshirt_size} error={errors.tshirt_size}
        onChange={(tshirt_size) => onChange({ tshirt_size })}
        options={config.sizes.map((s) => ({ value: s, label: s, off: (config.stock[s] ?? 0) <= 0 }))} />
      <Field id={`${id}-blood_group`} label="Blood group" hint="(optional)" error={errors.blood_group}>
        <select id={`${id}-blood_group`} class="field" value={runner.blood_group} onChange={(e) => onChange({ blood_group: e.currentTarget.value })}>
          <option value="">Choose</option>
          {BLOOD_GROUPS.map((b) => <option key={b} value={b}>{b}</option>)}
          <option value="UNKNOWN">Don’t know</option>
        </select>
      </Field>
    </>
  )
}

export const StepTitle = ({ n, children }: { n: number; children: ComponentChildren }) =>
  <h2 class="mb-4 flex items-center gap-2.5 text-2xl"><span class="step-no" aria-hidden="true">{n}</span>{children}</h2>
