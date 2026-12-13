import postgres from 'postgres'

const asNumber = (oid: number) => ({ to: oid, from: [oid], serialize: String, parse: Number })

export function connect(url: string, max: number) {
  return postgres(url, {
    max,
    prepare: false, // Supabase's transaction pooler (port 6543) does not keep prepared statements
    idle_timeout: 60,
    connect_timeout: 15,
    onnotice: () => {},
    types: {
      date: { to: 1082, from: [1082], serialize: String, parse: (s: string) => s }, // keep YYYY-MM-DD; no timezone shifts
      bigint: asNumber(20),
      numeric: asNumber(1700),
    },
  })
}
export type Sql = ReturnType<typeof connect>

/** Runs a single-statement RPC again if Postgres picked it as a deadlock/serialization victim. */
export async function withRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run()
    } catch (e) {
      const code = (e as { code?: string }).code
      if (i >= attempts || (code !== '40P01' && code !== '40001')) throw e
      await new Promise((r) => setTimeout(r, 30 * i + Math.random() * 50))
    }
  }
}
