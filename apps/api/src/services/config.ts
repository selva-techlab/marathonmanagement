import type { PublicConfig } from '@marathon/shared'
import type { Sql } from '../db'

/** Event details, categories and live stock. Every visitor needs them, so a burst shares one query every 10 seconds. */
export function createConfig(sql: Sql) {
  let cached: { at: number; value: Promise<PublicConfig> } | null = null

  async function load(): Promise<PublicConfig> {
    const [[event], categories, stock] = await Promise.all([
      sql`select event_name, event_date, venue, expo_info, registration_is_open() as registration_open, registration_opens, registration_closes,
            exists (select 1 from routes where published) as has_routes from event_settings where id = 1`,
      sql`select code, title, min_age, max_age, fee_paise,
            not exists (select 1 from bib_inventory b where b.category_id = c.id and b.status = 'AVAILABLE') as sold_out
          from race_categories c where active order by sort_order, id`,
      sql`select size, greatest(available, 0) as available from tshirt_reconciliation where active order by sort_order, size`,
    ])
    if (!event) throw new Error('event_settings is empty: run supabase/seed.sql')
    return {
      ...event, categories, sizes: stock.map((s) => s.size), stock: Object.fromEntries(stock.map((s) => [s.size, s.available])),
    } as unknown as PublicConfig
  }
  return {
    get(): Promise<PublicConfig> {
      if (cached && Date.now() - cached.at < 10_000) return cached.value
      const entry = { at: Date.now(), value: load() }
      cached = entry
      entry.value.catch(() => { if (cached === entry) cached = null })
      return entry.value
    },
    /** After an organiser changes settings. */
    reset() { cached = null },
  }
}
export type ConfigStore = ReturnType<typeof createConfig>
