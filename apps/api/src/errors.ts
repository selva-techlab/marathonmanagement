import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { AADHAAR_TAKEN } from '@marathon/shared'
import { ZodError } from 'zod'

export class ApiError extends Error {
  constructor(readonly status: ContentfulStatusCode, readonly code: string, message: string, readonly detail?: unknown) {
    super(message)
  }
}

/** Codes raised inside schema.sql, with the text a person sees. */
const DB_ERRORS: Record<string, [ContentfulStatusCode, string]> = {
  REGISTRATION_CLOSED: [403, 'Registration is closed.'],
  INVALID_PARTICIPANT_COUNT: [422, 'The number of runners does not fit this registration type.'],
  IDEMPOTENCY_KEY_REUSED: [409, 'The form changed after it was submitted. Submit it again.'],
  AGE_OR_CATEGORY_INVALID: [422, 'These runners do not meet the age limit of their category.'],
  CATEGORY_SOLD_OUT: [409, 'Not enough places are left in this category.'],
  TSHIRT_OUT_OF_STOCK: [409, 'Not enough T-shirts are left in this size. Choose another size.'],
  DUPLICATE_AADHAAR: [409, AADHAAR_TAKEN],
  AADHAAR_IN_PROGRESS: [409, 'A payment for this Aadhaar number is in progress on another phone. Try again in 20 minutes.'],
  AADHAAR_REQUIRED: [422, 'Enter the Aadhaar number.'],
  PARTICIPANT_NOT_EDITABLE: [409, 'This registration has expired or was rejected, so it cannot be changed.'],
  CATEGORY_CHANGE_UNPAID: [409, 'The category can be changed only after payment.'],
  BIB_ALREADY_COLLECTED: [409, 'The bib has been collected, so the category cannot be changed.'],
  TSHIRT_ALREADY_COLLECTED: [409, 'The T-shirt has been collected. Exchange it at the kit counter instead.'],
  ORDER_NOT_FOUND: [404, 'Order not found.'],
  ORDER_NOT_AWAITING_APPROVAL: [409, 'This order is no longer waiting for approval. Refresh the list.'],
  AMOUNT_MISMATCH: [422, 'The amount received does not match the order total.'],
  UTR_ALREADY_USED: [409, 'This UTR has already been used for another order.'],
  NOT_AWAITING_SIZE_SWAP: [409, 'This runner no longer needs a size change. Refresh the list.'],
}

export function onError(err: Error, c: Context) {
  if (err instanceof ApiError) return c.json({ code: err.code, message: err.message, detail: err.detail }, err.status)
  if (err instanceof ZodError)
    return c.json({
      code: 'INVALID_REQUEST', message: 'Some details are missing or wrong.',
      detail: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    }, 422)
  if (err instanceof HTTPException) return err.getResponse()

  const pg = err as Error & { code?: string; detail?: string }
  const known = pg.code === 'P0001' ? DB_ERRORS[err.message] : undefined
  if (known) {
    let detail: unknown
    try { detail = pg.detail ? JSON.parse(pg.detail) : undefined } catch { /* not JSON */ }
    return c.json({ code: err.message, message: known[1], detail }, known[0])
  }
  console.error(`[error] ${c.req.method} ${c.req.path.replace(/[MR][0-9a-f]{32}/, '<token>')}`, err)
  return c.json({ code: 'INTERNAL', message: 'Something went wrong on our side. Try again in a minute.' }, 500)
}
