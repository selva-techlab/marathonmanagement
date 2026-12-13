/**
 * Rules shared by the registration page, the API and the expo app.
 * No dependencies: this ships inside the public page, so every byte counts.
 */

/** Sizes are a list the organisers edit (Settings), so this is just text. */
export type Size = string
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const // or UNKNOWN, or ''
export type Gender = 'M' | 'F' | 'O'
export type OrderType = 'INDIVIDUAL' | 'GROUP' | 'INSTITUTION'
export type OrderStatus = 'PENDING_PAYMENT' | 'AWAITING_BANK_APPROVAL' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED'

export const GROUP_MAX = 15
export const BULK_MAX = 1000
export const INSTITUTION_KINDS = ['SCHOOL', 'COLLEGE', 'CORPORATE', 'RUNNING_CLUB', 'OTHER'] as const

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
  registration_open: boolean // the switch and the opening dates together
  registration_opens: string | null
  registration_closes: string | null
  has_routes: boolean
  categories: Category[]
  sizes: Size[] // in display order
  stock: Record<Size, number>
}

/** One runner as sent to the API. Nothing the API sends back to the public carries the full Aadhaar number. */
export interface Runner {
  full_name: string
  dob: string
  gender: Gender
  category_code: string
  tshirt_size: Size
  aadhaar: string
  blood_group: string // optional
  emergency_name: string
  emergency_phone: string
  phone?: string // bulk only; otherwise the payer's number
}

export type RunnerField = keyof Runner
export type FieldErrors = Partial<Record<RunnerField, string>>

export const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Accepts 98765 43210, +91-9876543210, 09876543210. Returns 10 digits or null. */
export function cleanPhone(s: string): string | null {
  const digits = s.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(digits) ? digits : null
}

// Verhoeff checksum: the last Aadhaar digit catches any single wrong digit and most swapped neighbours.
const D = ['0123456789', '1234067895', '2340178956', '3401289567', '4012395678', '5987604321', '6598710432', '7659821043', '8765932104', '9876543210']
const P = ['0123456789', '1576283094', '5803796142', '8916043527', '9453126870', '4286573901', '2793806415', '7046913258']
const verhoeff = (s: string) => [...s].reverse().reduce((c, d, i) => Number(D[c]![Number(P[i % 8]![Number(d)])]), 0) === 0

/** Removes the spaces and dashes people type between groups of four. */
export const cleanAadhaar = (v: unknown) => String(v ?? '').replace(/[\s-]/g, '')

/** Null when the number is well formed, otherwise what is wrong with it. */
export function aadhaarProblem(v: string): string | null {
  const s = cleanAadhaar(v)
  if (!s) return 'Enter the Aadhaar number'
  if (!/^\d{12}$/.test(s)) return 'Aadhaar must be exactly 12 digits'
  if (/^[01]/.test(s)) return 'An Aadhaar number does not start with 0 or 1'
  return verhoeff(s) ? null : 'This is not a valid Aadhaar number. Check the digits'
}
export const maskedAadhaar = (last4: string | null | undefined) => (last4 ? `XXXX-XXXX-${last4}` : '')
export const AADHAAR_TAKEN = 'This Aadhaar number is already registered.'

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

/** The distances a runner may enter, from their age on race day. */
export const eligible = (dob: string, rules: Rules) =>
  isRealDate(dob) ? rules.categories.filter((c) => { const a = ageOn(dob, rules.event_date); return a >= c.min_age && a <= c.max_age }) : rules.categories

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`

type Rules = Pick<PublicConfig, 'event_date' | 'categories' | 'sizes'>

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
  if (!rules.sizes.includes(r.tshirt_size)) e.tshirt_size = 'Choose a T-shirt size'
  const aadhaar = aadhaarProblem(r.aadhaar)
  if (aadhaar) e.aadhaar = aadhaar
  if (r.blood_group && r.blood_group !== 'UNKNOWN' && !(BLOOD_GROUPS as readonly string[]).includes(r.blood_group)) e.blood_group = 'Choose a blood group from the list'
  if (cleanName(r.emergency_name).length < 2) e.emergency_name = 'Enter the emergency contact’s name'
  if (!cleanPhone(r.emergency_phone)) e.emergency_phone = 'Enter a 10-digit emergency contact number'
  if (r.phone && !cleanPhone(r.phone)) e.phone = 'Mobile must be a 10-digit Indian number'
  return e
}

export interface SizeShortage { size: Size; requested: number; available: number }

export function sizeShortages(runners: Runner[], stock: Record<Size, number>): SizeShortage[] {
  return [...new Set(runners.map((r) => r.tshirt_size))].map((size) => ({
    size,
    requested: runners.filter((r) => r.tshirt_size === size).length,
    available: Math.max(0, stock[size] ?? 0),
  })).filter((s) => s.requested > s.available)
}

export const orderTotal = (runners: Pick<Runner, 'category_code'>[], categories: Category[]) =>
  runners.reduce((sum, r) => sum + (categories.find((c) => c.code === r.category_code)?.fee_paise ?? 0), 0)

/** Quotes a CSV cell, and stops Excel from running a name like "=HYPERLINK(...)" as a formula. */
export const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}
/** With a BOM, so Excel shows Tamil names correctly. */
export const toCsv = (rows: unknown[][]) => '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')

// ------------------------------------------------------------ bulk Excel -----

export const BULK_HEADERS = [
  'Full Name', 'Aadhaar Number', 'DOB (YYYY-MM-DD)', 'Gender', 'Category', 'T-Shirt Size',
  'Emergency Contact Name', 'Emergency Contact Number', 'Mobile (optional)', 'Blood Group (optional)',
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
  const s = String(v ?? '').trim()
  // Indian Excel rewrites dates as DD-MM-YYYY when it saves a CSV.
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s)
  return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : s
}

const GENDERS: Record<string, Gender> = { M: 'M', MALE: 'M', F: 'F', FEMALE: 'F', O: 'O', OTHER: 'O', TRANSGENDER: 'O' }

/** Finds a category from what people type: "21k", "21 K" and "21.1K" all mean the same race. */
function findCategory(v: unknown, categories: Category[]): string {
  const norm = (x: string) => x.replace(/\s|KM?$/gi, '').replace(/^21\.1$/, '21').toUpperCase()
  const typed = String(v ?? '').trim()
  return categories.find((c) => norm(c.code) === norm(typed))?.code ?? typed
}

/** Turns raw sheet cells (header row first) into a dry-run report. */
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
    const text = (n: number) => cleanName(String(c[n] ?? ''))
    const runner: Runner = {
      full_name: text(0),
      aadhaar: cleanAadhaar(c[1]),
      dob: cellToDate(c[2]),
      gender: GENDERS[text(3).toUpperCase()] ?? ('' as Gender),
      category_code: findCategory(c[4], config.categories),
      tshirt_size: text(5).toUpperCase(),
      emergency_name: text(6),
      emergency_phone: cleanPhone(text(7)) ?? text(7),
      phone: cleanPhone(text(8)) ?? text(8),
      blood_group: text(9).toUpperCase().replace(/\s/g, '').replace(/^DON.?TKNOW$/, 'UNKNOWN'),
    }
    const fields = validateRunner(runner, config)
    if (!isRealDate(runner.dob)) fields.dob = 'DOB must be written as YYYY-MM-DD, for example 2008-04-25'
    return { row, runner, errors: Object.values(fields) }
  })
  return summariseBulk(rows, config)
}

/** Re-checks rows already parsed (used by the server on submitted JSON). */
export const checkBulkRunners = (runners: Runner[], config: PublicConfig): BulkReport =>
  summariseBulk(runners.map((runner, i) => ({ row: i + 2, runner, errors: Object.values(validateRunner(runner, config)) })), config)

function summariseBulk(rows: BulkRow[], config: PublicConfig): BulkReport {
  const seen = new Map<string, number>()
  for (const r of rows) {
    const key = cleanAadhaar(r.runner.aadhaar)
    const first = seen.get(key)
    if (first !== undefined && key) r.errors.push(`Same Aadhaar number as row ${first}`)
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

// -------------------------------------------------------------- expenses -----

export const EXPENSE_CATEGORIES: Record<string, string> = {
  TSHIRTS: 'T-shirts', MEDALS: 'Medals', BIBS: 'Bibs', HYDRATION: 'Water', MEDICAL: 'Medical', PERMITS: 'Permissions',
  MARKETING: 'Marketing', VENUE: 'Venue', TIMING_VENDOR: 'Timing chip', PRINTING: 'Printing', OTHER: 'Miscellaneous',
}
export const PAYMENT_MODES: Record<string, string> = { UPI: 'UPI', CASH: 'Cash', BANK_TRANSFER: 'Bank transfer' }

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
