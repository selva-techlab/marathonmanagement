'use client'
import { VOLUNTEER_ROLES } from '@marathon/shared'
import { useState, type FormEvent } from 'react'
import { api } from '@/lib/api'
import { Labelled, Notice } from './ui'

export function VolunteerForm() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/volunteers', { body: Object.fromEntries(new FormData(e.currentTarget)) })
      setDone(true)
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }

  if (done) return <Notice tone="ok"><strong>Thank you, you are registered.</strong> An organizer will approve you soon. Remember your PIN: kit counter volunteers sign in to the scanner with it.</Notice>
  return (
    <form onSubmit={submit} className="panel space-y-4">
      <Labelled label="Full name"><input name="full_name" className="field" required minLength={2} maxLength={100} autoComplete="name" /></Labelled>
      <Labelled label="Mobile number"><input name="phone" className="field" type="tel" required maxLength={16} autoComplete="tel-national" /></Labelled>
      <Labelled label="Where would you like to help?">
        <select name="role" className="field" required defaultValue="">
          <option value="" disabled>Choose</option>
          {Object.entries(VOLUNTEER_ROLES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Labelled>
      <Labelled label="Choose a 6-digit PIN"><input name="pin" className="field" type="password" inputMode="numeric" required pattern="[0-9]{6}" maxLength={6} title="6 digits" autoComplete="new-password" /></Labelled>
      {error && <Notice tone="bad">{error}</Notice>}
      <button className="btn w-full" disabled={busy}>{busy ? 'Registering…' : 'Register as volunteer'}</button>
    </form>
  )
}
