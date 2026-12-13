import { aadhaarProblem } from '@marathon/shared'

/** Made-up numbers that pass the checksum. They start 2000 and count up, so they are easy to spot. */
export function testAadhaar(n: number): string {
  const first11 = `2000${String(n).padStart(7, '0')}`
  for (let d = 0; d < 10; d++) if (!aadhaarProblem(first11 + d)) return first11 + d
  throw new Error('no check digit')
}
