import { cleanPhone } from '@marathon/shared'
import type { Context } from 'hono'
import * as XLSX from 'xlsx'
import { z } from 'zod'
import type { Sql } from './db'
import { ApiError } from './errors'

export const uuid = (v: string) => {
  if (!z.uuid().safeParse(v).success) throw new ApiError(404, 'NOT_FOUND', 'Not found.')
  return v
}
export const phoneSchema = z.string().transform((s, ctx) => {
  const phone = cleanPhone(s)
  if (phone) return phone
  ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' })
  return z.NEVER
})
export const sizeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9 /-]{0,11}$/, 'Use up to 12 letters and digits for a size')

export const audit = (sql: Sql, actor: string, action: string, entity_id: string | null, detail: object = {}) =>
  sql`insert into audit_logs (actor, action, entity_id, detail) values (${actor}, ${action}, ${entity_id}, ${sql.json(detail as never)})`

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export function sendFile(c: Context, name: string, type: string, data: string | Uint8Array<ArrayBuffer>) {
  c.header('content-type', type)
  c.header('content-disposition', `attachment; filename="${name}"`)
  c.header('cache-control', 'no-store')
  return c.body(data)
}
export function xlsxFile(sheet: string, rows: unknown[][], widths: number[]): Uint8Array<ArrayBuffer> {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = widths.map((wch) => ({ wch }))
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, ws, sheet)
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer)
}
