'use client'
import { createClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useState } from 'react'
import { api, API_URL } from '@/lib/api'

// A path (demo hosting) means "on this website". On the server this client is never used, so any address will do.
const configured = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://localhost'
const supabaseUrl = configured.startsWith('/') ? (typeof window === 'undefined' ? 'http://localhost' : location.origin) + configured : configured

// Used only to sign in. All data goes through the API.
export const supabase = createClient(
  supabaseUrl,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? 'missing')

const accessToken = async () => (await supabase.auth.getSession()).data.session?.access_token ?? null

export const adminApi = async <T,>(path: string, options: { method?: string; body?: unknown } = {}) =>
  api<T>(`/admin${path}`, { ...options, token: await accessToken() })

export async function downloadCsv() {
  const res = await fetch(`${API_URL}/admin/participants.csv`, { headers: { authorization: `Bearer ${await accessToken()}` } })
  if (!res.ok) throw new Error('The list could not be downloaded. Try again.')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = 'participants.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

/** Loads an admin endpoint. `reload` keeps the old data on screen meanwhile. */
export function useAdmin<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try { setData(await adminApi<T>(path)); setError('') } catch (e) { setError((e as Error).message) }
  }, [path])
  useEffect(() => {
    let stale = false // ignores a slow answer to an earlier search
    adminApi<T>(path).then(
      (d) => { if (!stale) { setData(d); setError('') } },
      (e) => { if (!stale) setError((e as Error).message) })
    return () => { stale = true }
  }, [path])
  return { data, error, reload }
}

/** Runs a button's action, tracking its busy state and error text. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await action(); return true } catch (e) { setError((e as Error).message); return false } finally { setBusy(false) }
  }
  return { busy, error, run }
}

export const inr = (rupees: number) =>
  `${rupees < 0 ? '−' : ''}₹${Math.abs(rupees).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2, maximumFractionDigits: 2 })}`
export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
