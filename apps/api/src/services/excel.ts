import { BULK_HEADERS, BULK_MAX, readBulkSheet, type BulkReport, type PublicConfig } from '@marathon/shared'
import * as XLSX from 'xlsx'
import { ApiError } from '../errors'

export function buildTemplate(): Buffer {
  const runners = XLSX.utils.aoa_to_sheet([[...BULK_HEADERS]])
  // Text format for DOB and Aadhaar, so Excel keeps 2008-04-25 and 12 digits exactly as typed.
  for (let r = 1; r <= BULK_MAX; r++)
    for (const c of [1, 4]) runners[XLSX.utils.encode_cell({ r, c })] = { t: 's', v: '', z: '@' }
  runners['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: BULK_MAX, c: 6 } })
  runners['!cols'] = [28, 18, 6, 10, 18, 24, 30].map((wch) => ({ wch }))

  const help = XLSX.utils.aoa_to_sheet([
    ['Fill the Runners sheet, one row per runner. Do not rename or move the columns.'], [''],
    ['Column', 'What to enter', 'Example'],
    ['Full Name', 'As on the ID card', 'Priya Murugan'],
    ['DOB (YYYY-MM-DD)', 'Year-month-day', '2008-04-25'],
    ['Age', 'Completed years', 18],
    ['Gender', 'M, F or Other', 'F'],
    ['Aadhaar Number', '12 digits. Only the last 4 are ever sent or stored', '2345 6789 0123'],
    ['Category', '5K, 10K or 21.1K', '10K'],
    ['T-Shirt Size', 'XS, S, M, L, XL or XXL', 'M'],
  ])
  help['!cols'] = [{ wch: 22 }, { wch: 52 }, { wch: 18 }]

  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, runners, 'Runners')
  XLSX.utils.book_append_sheet(book, help, 'How to fill')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true })
}

export function validateWorkbook(file: ArrayBuffer, config: PublicConfig): BulkReport {
  // .xlsx is a zip. This keeps SheetJS from guessing at CSV, HTML and other formats.
  const head = new Uint8Array(file, 0, Math.min(4, file.byteLength))
  if (head[0] !== 0x50 || head[1] !== 0x4b) throw new ApiError(422, 'NOT_XLSX', 'This is not an .xlsx file. Use the template.')
  let cells: unknown[][]
  try {
    const book = XLSX.read(file, { type: 'array', sheetRows: BULK_MAX + 2, sheets: 0, cellFormula: false, cellHTML: false })
    cells = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, raw: true, defval: '' })
  } catch {
    throw new ApiError(422, 'UNREADABLE_XLSX', 'This Excel file could not be read. Save it again as .xlsx.')
  }
  return readBulkSheet(cells, config)
}
