import type { BulkRow, OrderType, Runner, SizeShortage } from '@marathon/shared'

export interface Bulk {
  fileName: string
  runners: Runner[] // valid rows only
  problems: Pick<BulkRow, 'row' | 'errors'>[]
  shortages: SizeShortage[]
}

export interface Draft {
  type: OrderType
  payer: { name: string; phone: string; email: string }
  solo: Runner
  group: Runner[]
  institution: { name: string; kind: string; gstin: string; address: string }
  bulk: Bulk | null
  /** The last submission, so pressing Pay again (even after a reload) reuses the same order. */
  attempt: { key: string; body: string } | null
}

export const blankRunner = (): Runner => ({
  full_name: '', dob: '', gender: '' as Runner['gender'], category_code: '', tshirt_size: '' as Runner['tshirt_size'], aadhaar_last4: '',
})
export const blankDraft = (): Draft => ({
  type: 'INDIVIDUAL',
  payer: { name: '', phone: '', email: '' },
  solo: blankRunner(),
  group: [blankRunner(), blankRunner()],
  institution: { name: '', kind: '', gstin: '', address: '' },
  bulk: null,
  attempt: null,
})

const KEY = 'marathon-draft-v1'

// Storage can be full or blocked (private mode). The form must work regardless.
export function loadDraft(): Draft | null {
  try {
    const saved = localStorage.getItem(KEY)
    return saved ? { ...blankDraft(), ...(JSON.parse(saved) as Draft) } : null
  } catch { return null }
}
export function saveDraft(d: Draft) {
  try { localStorage.setItem(KEY, JSON.stringify(d)) } catch { /* keep going without it */ }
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
