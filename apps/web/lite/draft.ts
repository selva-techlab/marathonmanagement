import type { Runner } from '@marathon/shared'

export interface Draft {
  payer: { phone: string; email: string }
  emergency: { name: string; phone: string } // one for the whole form
  runners: Participant[]
}
export type Participant = Omit<Runner, 'emergency_name' | 'emergency_phone' | 'phone'>

export const blankRunner = (): Participant => ({
  full_name: '', aadhaar: '', dob: '', gender: '' as Runner['gender'], category_code: '', tshirt_size: '', blood_group: '',
})
export const blankDraft = (): Draft => ({ payer: { phone: '', email: '' }, emergency: { name: '', phone: '' }, runners: [blankRunner()] })

const KEY = 'marathon-draft-v2', OLD_KEY = 'marathon-draft-v1'

// Storage can be full or blocked (private mode). The form must work regardless.
export function loadDraft(): Draft | null {
  try {
    localStorage.removeItem(OLD_KEY)
    const saved = localStorage.getItem(KEY)
    return saved ? { ...blankDraft(), ...(JSON.parse(saved) as Draft) } : null
  } catch { return null }
}
/** Family phones are shared, so Aadhaar numbers are never kept on the device: they are typed again after a reload. */
export function saveDraft(d: Draft) {
  const safe: Draft = { ...d, runners: d.runners.map((r) => ({ ...r, aadhaar: '' })) }
  try { localStorage.setItem(KEY, JSON.stringify(safe)) } catch { /* keep going without it */ }
}
export function clearDraft() {
  try { localStorage.removeItem(KEY) } catch { /* nothing to clear */ }
}

/** crypto.randomUUID needs https; this also works over plain http on a local network. */
export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 15) | 64
  b[8] = (b[8]! & 63) | 128
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
