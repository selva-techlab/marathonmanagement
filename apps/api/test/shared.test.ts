import { aadhaarProblem, ageOn, cleanPhone, eligible, readBulkSheet, BULK_HEADERS, type PublicConfig } from '@marathon/shared'
import { expect, test } from 'vitest'
import { testAadhaar } from './aadhaar-numbers'

test('Aadhaar: length, first digit and Verhoeff checksum', () => {
  expect(aadhaarProblem('999999990019')).toBeNull() // UIDAI's own test number
  expect(aadhaarProblem('9999 9999-0019')).toBeNull()
  expect(aadhaarProblem('')).toContain('Enter')
  expect(aadhaarProblem('99999999001')).toContain('12 digits')
  expect(aadhaarProblem('099999990019')).toContain('0 or 1')
  expect(aadhaarProblem('199999990019')).toContain('0 or 1')
  const good = testAadhaar(1)
  expect(aadhaarProblem(good)).toBeNull()
  for (let i = 1; i < 12; i++) for (let d = 2; d < 10; d++) {
    if (String(d) === good[i]) continue
    expect(aadhaarProblem(good.slice(0, i) + d + good.slice(i + 1))).toContain('not a valid')
  }
})

const config = {
  event_date: '2027-02-21', sizes: ['S', 'M'], stock: { S: 5, M: 1 },
  categories: [{ code: '5K', min_age: 8, max_age: 99, fee_paise: 100 }, { code: '21K', min_age: 18, max_age: 99, fee_paise: 300 }],
} as unknown as PublicConfig

test('age on race day decides the distances', () => {
  expect([ageOn('2009-02-21', '2027-02-21'), ageOn('2009-02-22', '2027-02-21')]).toEqual([18, 17])
  expect(eligible('2009-02-22', config).map((c) => c.code)).toEqual(['5K'])
  expect(eligible('2009-02-21', config).map((c) => c.code)).toEqual(['5K', '21K'])
  expect([cleanPhone('+91 98765 43210'), cleanPhone('5876543210')]).toEqual(['9876543210', null])
})

test('bulk rows: aliases, Indian dates, and every rule of the form', () => {
  const row = (over: Record<number, unknown> = {}, n = 1) =>
    Object.assign(['Priya M', testAadhaar(n), '2005-04-25', 'female', '21.1k', 's', 'Mani', '9876543210', '', 'o+'], over)
  const r = readBulkSheet([[...BULK_HEADERS], row(), row({ 2: '25-04-2005', 4: '5 km' }, 2), row({}, 1), row({ 1: '234567890123' }),
    row({ 7: '123' }, 3), row({ 9: 'Z+' }, 4), row({ 2: '2016-01-01' }, 5)], config)
  expect(r.rows[0]!.runner).toMatchObject({ category_code: '21K', gender: 'F', tshirt_size: 'S', blood_group: 'O+' })
  expect(r.rows[1]!.runner).toMatchObject({ dob: '2005-04-25', category_code: '5K' })
  expect(r.rows.map((x) => x.errors.length)).toEqual([0, 0, 1, 1, 1, 1, 1])
  expect(r.rows[2]!.errors[0]).toBe('Same Aadhaar number as row 2')
  expect([r.valid, r.total_paise]).toEqual([2, 400])
})
