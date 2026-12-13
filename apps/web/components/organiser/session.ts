'use client'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { api, API_URL } from '@/lib/api'

export interface Me { email: string; full_name: string; role: 'ADMIN' | 'VOLUNTEER' }
/** Only decides what to show. The API checks the role itself on every call. */
export const MeContext = createContext<Me | null>(null)
export const useIsAdmin = () => useContext(MeContext)?.role === 'ADMIN'

/** Fired when the API says the session is over, so the sign-in form comes back from any screen. */
export const SESSION_ENDED = 'organiser-session-ended'

/** The session is an HttpOnly cookie: scripts cannot read it, the browser sends it along. */
export async function orgApi<T>(path: string, options: { method?: string; body?: unknown; timeout?: number } = {}): Promise<T> {
  try {
    return await api<T>(`/organiser${path}`, { ...options, cookies: true })
  } catch (e) {
    if ((e as { code?: string }).code === 'SIGN_IN_REQUIRED') dispatchEvent(new Event(SESSION_ENDED))
    throw e
  }
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
export async function download(path: string, name: string) {
  const res = await fetch(`${API_URL}/organiser${path}`, { credentials: 'include' }).catch(() => null)
  if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.message ?? 'The file could not be downloaded. Try again.')
  saveBlob(await res.blob(), name)
}

/** Sends a file straight to storage with a one-time link from the API, and returns its stored path. */
export async function uploadFile(endpoint: string, file: Blob, maxMb: number): Promise<string> {
  if (file.size > maxMb * 1024 * 1024) throw new Error(`The file is larger than ${maxMb} MB. Choose a smaller one.`)
  const { path, upload_url } = await orgApi<{ path: string; upload_url: string }>(endpoint, { body: { content_type: file.type } })
  const res = await fetch(upload_url, { method: 'PUT', body: file, headers: { 'content-type': file.type } }).catch(() => null)
  if (!res?.ok) throw new Error('The file could not be uploaded. Try again.')
  return path
}

/** Phone photos are 3-8 MB. A readable JPEG is a tenth of that, which matters on mobile data. */
export async function shrinkPhoto(file: File, longestSide: number): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, longestSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff' // a transparent PNG would turn black
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85))
    return out && out.size < file.size ? out : file
  } catch { return file }
}

/** Loads a portal endpoint. `reload` keeps the old data on screen meanwhile. */
export function useOrg<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try { setData(await orgApi<T>(path)); setError('') } catch (e) { setError((e as Error).message) }
  }, [path])
  useEffect(() => {
    let stale = false // ignores a slow answer to an earlier search
    orgApi<T>(path).then(
      (d) => { if (!stale) { setData(d); setError('') } },
      (e) => { if (!stale) setError((e as Error).message) })
    return () => { stale = true }
  }, [path])
  return { data, error, reload }
}

/** The value, 300 ms after typing stops. */
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const t = setTimeout(() => setSettled(value), 300); return () => clearTimeout(t) }, [value])
  return settled
}
export const queryString = (o: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)])).toString()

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
export const day = (iso: string, year = false) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }), timeZone: 'UTC' })
