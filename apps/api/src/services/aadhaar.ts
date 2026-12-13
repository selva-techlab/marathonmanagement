import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { cleanAadhaar, cleanPhone, type Runner } from '@marathon/shared'
import type { Sql } from '../db'

/**
 * Aadhaar numbers are encrypted here, before they reach the database. The same
 * number encrypts differently each time, so `hash` (a keyed fingerprint) is what
 * the UNIQUE index compares. Both keys come from AADHAAR_KEY.
 */
export function createVault(secret: string) {
  const derive = (use: string) => Buffer.from(hkdfSync('sha256', secret, 'marathon', use, 32))
  const cipherKey = derive('aadhaar-encrypt'), hashKey = derive('aadhaar-hash')
  const hash = (text: string) => createHmac('sha256', hashKey).update(text).digest('hex')

  function encrypt(number: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', cipherKey, iv)
    const body = Buffer.concat([cipher.update(number, 'utf8'), cipher.final()])
    return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }
  function decrypt(stored: string | null): string {
    if (!stored) return ''
    const raw = Buffer.from(stored.slice(3), 'base64')
    const d = createDecipheriv('aes-256-gcm', cipherKey, raw.subarray(0, 12)).setAuthTag(raw.subarray(12, 28))
    return d.update(raw.subarray(28), undefined, 'utf8') + d.final('utf8')
  }
  const seal = (input: string) => {
    const number = cleanAadhaar(input)
    return { aadhaar: encrypt(number), aadhaar_hash: hash(number), aadhaar_last4: number.slice(-4) }
  }
  /** A validated runner, in the form create_registration_order takes. */
  const sealRunner = (r: Runner) => ({
    ...r, ...seal(r.aadhaar), emergency_phone: cleanPhone(r.emergency_phone), phone: r.phone ? cleanPhone(r.phone) : '',
  })

  /** With the wrong key, old numbers could not be read and duplicates would slip through: refuse to start. */
  async function check(sql: Sql) {
    const mark = hash('key-check')
    await sql`update event_settings set aadhaar_key_check = ${mark} where aadhaar_key_check is null`
    const [row] = await sql`select aadhaar_key_check as mark from event_settings`
    if (row && row.mark !== mark) throw new Error('AADHAAR_KEY is not the key this database was set up with. Put the original key back.')
  }
  return { hash, decrypt, seal, sealRunner, check }
}
export type Vault = ReturnType<typeof createVault>
