import { readFileSync } from 'node:fs'
import postgres from 'postgres'

/**
 * Tests rebuild the `public` schema from supabase/*.sql, so they only accept a
 * database whose name ends in "_test". Never point this at Supabase.
 */
export const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/marathon_test'

export async function resetDatabase() {
  if (!new URL(TEST_URL).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a *_test database')
  const sql = postgres(TEST_URL, { max: 1, onnotice: () => {} })
  const file = (name: string) => readFileSync(new URL(`../../../supabase/${name}`, import.meta.url), 'utf8')
  await sql.unsafe('drop schema public cascade; create schema public')
  await sql.unsafe(file('schema.sql'))
  await sql.unsafe(file('migrations/002_organiser_portal.sql'))
  await sql.unsafe(file('seed.sql'))
  await sql.end()
}
