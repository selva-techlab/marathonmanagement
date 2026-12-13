/**
 * Rules shared by the registration page, the API and the expo app.
 * No dependencies: this ships inside the public page, so every byte counts.
 */

export const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'] as const
export type Size = (typeof SIZES)[number]
export type Gender = 'M' | 'F' | 'O'
export type OrderType = 'INDIVIDUAL' | 'GROUP' | 'INSTITUTION'
export type OrderStatus = 'PENDING_PAYMENT' | 'AWAITING_BANK_APPROVAL' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED'

export const GROUP_MIN = 2
export const GROUP_MAX = 15
export const BULK_MAX = 1000
export const INSTITUTION_KINDS = ['SCHOOL', 'COLLEGE', 'CORPORATE', 'OTHER'] as const

export interface Category {
  code: string
  title: string
  min_age: number
  max_age: number
  fee_paise: number
  sold_out: boolean
}

export interface PublicConfig {
  event_name: string
  event_date: string // YYYY-MM-DD
  venue: string
  expo_info: string
  registration_open: boolean
  categories: Category[]
  stock: Record<Size, number>
}

/** One runner as sent to the API. The full Aadhaar number never appears here. */
export interface Runner {
  full_name: string
  dob: string
  gender: Gender
  category_code: string
  tshirt_size: Size
  aadhaar_last4: string
}

export type RunnerField = keyof Runner
export type FieldErrors = Partial<Record<RunnerField, string>>

export const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Accepts 98765 43210, +91-9876543210, 09876543210. Returns 10 digits or null. */
export function cleanPhone(s: string): string | null {
  const digits = s.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(digits) ? digits : null
}

export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Completed years on a given day. Both dates are YYYY-MM-DD. */
export function ageOn(dob: string, on: string): number {
  const [by, bm, bd] = dob.split('-').map(Number) as [number, number, number]
  const [y, m, d] = on.split('-').map(Number) as [number, number, number]
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0)
}

export const runnerKey = (r: Pick<Runner, 'full_name' | 'dob' | 'category_code'>) =>
  `${cleanName(r.full_name).toLowerCase()}|${r.dob}|${r.category_code}`

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`

type Rules = Pick<PublicConfig, 'event_date' | 'categories'>

export function validateRunner(r: Runner, rules: Rules): FieldErrors {
  const e: FieldErrors = {}
  const name = cleanName(r.full_name)
  if (name.length < 2 || name.length > 100) e.full_name = 'Enter the full name'
  else if (!/^[\p{L}\p{M}.'\- ]+$/u.test(name)) e.full_name = 'Use letters only in the name'

  const category = rules.categories.find((c) => c.code === r.category_code)
  if (!category) e.category_code = 'Choose a race category'

  if (!isRealDate(r.dob)) e.dob = 'Enter the date of birth'
  else {
    const age = ageOn(r.dob, rules.event_date)
    if (age < 3 || age > 100) e.dob = 'Check the year of birth'
    else if (category && (age < category.min_age || age > category.max_age))
      e.dob = `${category.code} is for ages ${category.min_age} to ${category.max_age}. This runner will be ${age} on race day`
  }
  if (!['M', 'F', 'O'].includes(r.gender)) e.gender = 'Choose the gender'
  if (!SIZES.includes(r.tshirt_size)) e.tshirt_size = 'Choose a T-shirt size'
  // Optional on the form; the bulk template requires it (see readBulkSheet).
  if (r.aadhaar_last4 && !/^\d{4}$/.test(r.aadhaar_last4)) e.aadhaar_last4 = 'Enter the last 4 digits of Aadhaar'
  return e
}

export interface SizeShortage { size: Size; requested: number; available: number }

export function sizeShortages(runners: Runner[], stock: Record<Size, number>): SizeShortage[] {
  return SIZES.map((size) => ({
    size,
    requested: runners.filter((r) => r.tshirt_size === size).length,
    available: Math.max(0, stock[size] ?? 0),
  })).filter((s) => s.requested > s.available)
}

export const orderTotal = (runners: Pick<Runner, 'category_code'>[], categories: Category[]) =>
  runners.reduce((sum, r) => sum + (categories.find((c) => c.code === r.category_code)?.fee_paise ?? 0), 0)

// ------------------------------------------------------------ bulk Excel -----

export const BULK_HEADERS = [
  'Full Name', 'DOB (YYYY-MM-DD)', 'Age', 'Gender', 'Aadhaar Number',
  'Category (5K/10K/21.1K)', 'T-Shirt Size (XS/S/M/L/XL/XXL)',
] as const

export interface BulkRow { row: number; runner: Runner; errors: string[] }
export interface BulkReport {
  rows: BulkRow[]
  valid: number
  invalid: number
  shortages: SizeShortage[]
  total_paise: number // valid rows only
  fatal: string | null // the sheet itself is unusable
}

const emptyReport = (fatal: string): BulkReport => ({ rows: [], valid: 0, invalid: 0, shortages: [], total_paise: 0, fatal })

/** Excel stores a typed date as a day count from 1899-12-30. */
function cellToDate(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v) && v > 1 && v < 80000)
    return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10)
  return String(v ?? '').trim()
}

/** Keeps only the last 4 digits. Returns '' when the value is not an Aadhaar number. */
export function maskAadhaar(v: unknown): string {
  const s = String(v ?? '').replace(/[\s-]/g, '')
  return /^[2-9]\d{11}$/.test(s) ? s.slice(-4) : ''
}

const GENDERS: Record<string, Gender> = { M: 'M', MALE: 'M', F: 'F', FEMALE: 'F', O: 'O', OTHER: 'O', TRANSGENDER: 'O' }

/**
 * Turns raw sheet cells (header row first, as from sheet_to_json({header: 1, raw: true}))
 * into a dry-run report. Runs in the browser, so a full Aadhaar number never
 * leaves the school's computer, and again on the server for raw file uploads.
 */
export function readBulkSheet(cells: unknown[][], config: PublicConfig): BulkReport {
  const norm = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  const header = (cells[0] ?? []).map(norm)
  const missing = BULK_HEADERS.filter((h, i) => header[i] !== norm(h))
  if (missing.length)
    return emptyReport(`The column headings do not match the template. Check: ${missing.join(', ')}. Download the template again and paste your list into it.`)

  const filled = cells.slice(1).map((c, i) => ({ c, row: i + 2 })).filter(({ c }) => c.some((v) => norm(v) !== ''))
  if (!filled.length) return emptyReport('The sheet has no runners. Fill one row per runner below the headings.')
  if (filled.length > BULK_MAX) return emptyReport(`One file can hold up to ${BULK_MAX} runners. Split the list into two files.`)

  const rows = filled.map(({ c, row }): BulkRow => {
    const code = String(c[5] ?? '').replace(/\s/g, '').toUpperCase()
    const runner: Runner = {
      full_name: cleanName(String(c[0] ?? '')),
      dob: cellToDate(c[1]),
      gender: GENDERS[norm(c[3]).toUpperCase()] ?? ('' as Gender),
      aadhaar_last4: maskAadhaar(c[4]),
      category_code: code === '21K' ? '21.1K' : code,
      tshirt_size: norm(c[6]).toUpperCase() as Size,
    }
    const fields = validateRunner(runner, config)
    if (!runner.aadhaar_last4) fields.aadhaar_last4 = 'Aadhaar must be 12 digits'
    if (!isRealDate(runner.dob)) fields.dob = 'DOB must be written as YYYY-MM-DD, for example 2008-04-25'
    const errors = Object.values(fields)
    const age = Number(c[2])
    if (norm(c[2]) === '' || !Number.isInteger(age)) errors.push('Age is missing')
    // A birthday between today and race day makes either age correct.
    else if (isRealDate(runner.dob) && Math.abs(age - ageOn(runner.dob, config.event_date)) > 1)
      errors.push(`Age ${age} does not match the DOB`)
    return { row, runner, errors }
  })
  return summariseBulk(rows, config)
}

/** Re-checks rows already parsed (used by the server on submitted JSON). */
export const checkBulkRunners = (runners: Runner[], config: PublicConfig): BulkReport =>
  summariseBulk(runners.map((runner, i) => ({ row: i + 2, runner, errors: Object.values(validateRunner(runner, config)) })), config)

function summariseBulk(rows: BulkRow[], config: PublicConfig): BulkReport {
  const seen = new Map<string, number>()
  for (const r of rows) {
    const key = runnerKey(r.runner)
    const first = seen.get(key)
    if (first !== undefined && r.runner.full_name) r.errors.push(`Same runner as row ${first}`)
    else seen.set(key, r.row)
  }
  const valid = rows.filter((r) => !r.errors.length).map((r) => r.runner)
  return {
    rows, fatal: null,
    valid: valid.length,
    invalid: rows.length - valid.length,
    shortages: sizeShortages(valid, config.stock),
    total_paise: orderTotal(valid, config.categories),
  }
}

// --------------------------------------------------------- expo hand-over -----

/** What a volunteer's phone keeps offline. No phone numbers. */
export interface ExpoRunner {
  id: string
  order_code: string
  master_token: string
  qr_token: string
  full_name: string
  gender: Gender
  aadhaar_last4: string | null
  category_code: string
  bib_number: string | null
  tshirt_size: Size
  tshirt_status: 'RESERVED' | 'SIZE_SWAP_REQUIRED' | 'DISTRIBUTED' | 'SWAPPED' | 'PENDING'
  distributed_size: Size | null
  bib_collected_at: string | null
  tshirt_collected_at: string | null
  updated_at: string
}

export interface HandoverEvent {
  client_event_id: string
  participant_id: string
  action: 'HANDOVER' | 'EXCHANGE'
  bib_handed: boolean
  tshirt_size: Size | null
  handed_over_at: string
}
export type HandoverOutcome = 'APPLIED' | 'CONFLICT' | 'REPLAY' | 'NOT_ELIGIBLE'

export const VOLUNTEER_ROLES = {
  BIB_COUNTER: 'Expo bib counter',
  TSHIRT_COUNTER: 'T-shirt counter',
  HYDRATION: 'Hydration',
  ROUTE_MARSHAL: 'Route marshal',
} as const
export type VolunteerRole = keyof typeof VOLUNTEER_ROLES
export const SCANNER_ROLES: VolunteerRole[] = ['BIB_COUNTER', 'TSHIRT_COUNTER']

/** QR content is the bare token: M… = whole order, R… = one runner. */
export const QR_TOKEN = /^[MR][0-9a-f]{32}$/
