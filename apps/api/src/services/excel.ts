import { BULK_HEADERS, BULK_MAX, readBulkSheet, type BulkReport, type PublicConfig } from '@marathon/shared'
import * as XLSX from 'xlsx'
import { ApiError } from '../errors'

export function buildTemplate(config: PublicConfig): Uint8Array<ArrayBuffer> {
  const runners = XLSX.utils.aoa_to_sheet([[...BULK_HEADERS]])
  // Text format, so Excel keeps 2008-04-25, 12-digit and 10-digit numbers exactly as typed.
  for (let r = 1; r <= BULK_MAX; r++)
    for (const c of [1, 2, 7, 8]) runners[XLSX.utils.encode_cell({ r, c })] = { t: 's', v: '', z: '@' }
  runners['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: BULK_MAX, c: BULK_HEADERS.length - 1 } })
  runners['!cols'] = [28, 18, 18, 10, 12, 14, 26, 26, 18, 22].map((wch) => ({ wch }))

  const codes = config.categories.map((c) => `${c.code} (age ${c.min_age} to ${c.max_age})`).join(', ')
  const help = XLSX.utils.aoa_to_sheet([
    ['Fill the Participants sheet, one row per person. Do not rename or move the columns.'], [''],
    ['Column', 'What to enter', 'Example'],
    ['Full Name', 'As on the ID card', 'Priya Murugan'],
    ['Aadhaar Number', '12 digits. Each person needs their own', 'XXXX XXXX 1234'],
    ['DOB (YYYY-MM-DD)', 'Year-month-day', '2008-04-25'],
    ['Gender', 'Male, Female or Other', 'Female'],
    ['Category', codes, config.categories[0]?.code ?? ''],
    ['T-Shirt Size', config.sizes.join(', '), config.sizes[0] ?? ''],
    ['Emergency Contact Name', 'Parent, spouse or friend', 'Murugan S'],
    ['Emergency Contact Number', '10-digit mobile number', '9876543210'],
    ['Mobile (optional)', 'Blank means the institution’s number is used', ''],
    ['Blood Group (optional)', 'A+, A-, B+, B-, AB+, AB-, O+, O- or Don’t know', 'O+'],
  ])
  help['!cols'] = [{ wch: 26 }, { wch: 60 }, { wch: 18 }]

  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, runners, 'Participants')
  XLSX.utils.book_append_sheet(book, help, 'How to fill')
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer)
}

/** Reads a filled template, saved as .xlsx or .csv. */
export function validateWorkbook(file: ArrayBuffer, config: PublicConfig): BulkReport {
  const head = new Uint8Array(file, 0, Math.min(4, file.byteLength))
  const isXlsx = head[0] === 0x50 && head[1] === 0x4b // .xlsx is a zip
  let cells: unknown[][]
  try {
    const options = { sheetRows: BULK_MAX + 2, sheets: 0, cellFormula: false, cellHTML: false }
    const book = isXlsx ? XLSX.read(file, { ...options, type: 'array' })
      // raw keeps CSV cells as typed: no guessing at dates or 12-digit numbers.
      : XLSX.read(new TextDecoder('utf-8', { fatal: true }).decode(file), { ...options, type: 'string', raw: true })
    cells = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, raw: true, defval: '' })
  } catch {
    throw new ApiError(422, 'UNREADABLE_FILE', 'This file could not be read. Save it as .xlsx or “CSV UTF-8” and choose it again.')
  }
  return readBulkSheet(cells, config)
}
