/** @jsxImportSource preact */
import { rupees, SIZES, type Category, type FieldErrors, type PublicConfig, type Runner } from '@marathon/shared'
import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'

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
  id: string; label: string; hint?: string; error?: string; value: string; onInput: (v: string) => void
  type?: 'text' | 'tel' | 'email'; inputMode?: 'numeric' | 'tel' | 'email' | 'text'; autoComplete?: string; maxLength?: number; placeholder?: string
}
export function TextField({ id, label, hint, error, onInput, type, ...input }: InputProps) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <input {...input} type={type as 'text'} id={id} class="field" aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-e` : undefined}
        onInput={(e) => onInput(e.currentTarget.value)} />
    </Field>
  )
}

/** Typed as DD/MM/YYYY on the number pad: far quicker than scrolling a date picker back 40 years. */
function DobField({ id, value, error, onChange }: { id: string; value: string; error?: string; onChange: (iso: string) => void }) {
  const shown = /^\d{4}-\d\d-\d\d$/.test(value) ? value.split('-').reverse().join('/') : value
  return (
    <TextField id={id} label="Date of birth" hint="DD/MM/YYYY" error={error} value={shown} inputMode="numeric" maxLength={10} autoComplete="off"
      onInput={(v) => {
        const d = v.replace(/\D/g, '').slice(0, 8)
        if (d.length === 8) return onChange(`${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}`)
        // Add the slash only while typing forward, so backspace can pass it.
        const typing = v.length > shown.length
        onChange(d.slice(0, 2) + (d.length > 2 || (d.length === 2 && typing) ? '/' : '') + d.slice(2, 4)
          + (d.length > 4 || (d.length === 4 && typing) ? '/' : '') + d.slice(4))
      }} />
  )
}

function CategoryPicker({ id, categories, value, error, onChange }: {
  id: string; categories: Category[]; value: string; error?: string; onChange: (v: string) => void
}) {
  return (
    <fieldset class="mb-4">
      <legend class="mb-2 font-semibold">Distance</legend>
      <div class="grid grid-cols-3 gap-2 sm:gap-3">
        {categories.map((c, i) => (
          <label key={c.code} class={`relative flex flex-col gap-1 rounded-xl border-2 bg-paper p-3 sm:p-4 ${
            value === c.code ? 'border-track ring-3 ring-track/25' : 'border-line'} ${c.sold_out ? 'opacity-50' : ''} has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-acc`}>
            <input type="radio" name={id} id={i === 0 ? id : undefined} value={c.code} checked={value === c.code} disabled={c.sold_out}
              class="sr-only" onChange={() => onChange(c.code)} />
            {value === c.code && <span class="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full bg-track"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.5 3.5L13 4.5" fill="none" stroke="#fff" stroke-width="2.5" /></svg></span>}
            <span class="figure text-3xl sm:text-[2.75rem]">{c.code}</span>
            <span class="text-xs leading-snug text-muted sm:text-sm">{c.title}<br />{c.min_age}+ years</span>
            <span class="mt-auto text-lg font-bold">{c.sold_out ? 'Full' : rupees(c.fee_paise)}</span>
          </label>
        ))}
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

export function RunnerFields({ id, runner, errors, config, onChange }: {
  id: string; runner: Runner; errors: FieldErrors; config: PublicConfig; onChange: (patch: Partial<Runner>) => void
}) {
  const [showAadhaar, setShowAadhaar] = useState(!!runner.aadhaar_last4)
  return (
    <>
      <CategoryPicker id={`${id}-category_code`} categories={config.categories} value={runner.category_code} error={errors.category_code}
        onChange={(category_code) => onChange({ category_code })} />
      <TextField id={`${id}-full_name`} label="Runner’s full name" value={runner.full_name} error={errors.full_name} maxLength={100}
        autoComplete="off" onInput={(full_name) => onChange({ full_name })} />
      <DobField id={`${id}-dob`} value={runner.dob} error={errors.dob} onChange={(dob) => onChange({ dob })} />
      <Chips id={`${id}-gender`} legend="Gender" value={runner.gender} error={errors.gender} onChange={(gender) => onChange({ gender })}
        options={[{ value: 'M', label: 'Male' }, { value: 'F', label: 'Female' }, { value: 'O', label: 'Other' }]} />
      <Chips id={`${id}-tshirt_size`} legend="T-shirt size" value={runner.tshirt_size} error={errors.tshirt_size}
        onChange={(tshirt_size) => onChange({ tshirt_size })}
        options={SIZES.map((s) => ({ value: s, label: s, off: (config.stock[s] ?? 0) <= 0 }))} />
      {showAadhaar || runner.aadhaar_last4
        ? <TextField id={`${id}-aadhaar_last4`} label="Aadhaar, last 4 digits" hint="(optional)" value={runner.aadhaar_last4} error={errors.aadhaar_last4}
            inputMode="numeric" maxLength={4} autoComplete="off" onInput={(v) => onChange({ aadhaar_last4: v.replace(/\D/g, '').slice(0, 4) })} />
        : <button type="button" class="mb-2 min-h-10 font-semibold text-link underline" onClick={() => setShowAadhaar(true)}>Add last 4 digits of Aadhaar (faster kit pickup)</button>}
    </>
  )
}

export const StepTitle = ({ n, children }: { n: number; children: ComponentChildren }) =>
  <h2 class="mb-4 flex items-center gap-2.5 text-2xl"><span class="step-no" aria-hidden="true">{n}</span>{children}</h2>
