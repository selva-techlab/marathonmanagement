import { QR_TOKEN, type ExpoRunner, type HandoverEvent, type HandoverOutcome, type Size } from '@marathon/shared'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { api } from './api'

/** The volunteer phone's own copy of the start list, plus handovers not yet sent. */
interface ExpoSchema extends DBSchema {
  runners: { key: string; value: ExpoRunner; indexes: { qr_token: string; master_token: string; bib_number: string; order_code: string } }
  queue: { key: string; value: HandoverEvent; indexes: { participant_id: string; handed_over_at: string } }
  meta: { key: string; value: unknown }
}
export interface StockRow { size: Size; available: number; physical_remaining: number }

let opened: Promise<IDBPDatabase<ExpoSchema>> | null = null
const db = () => (opened ??= openDB<ExpoSchema>('marathon-expo', 1, {
  upgrade(d) {
    const runners = d.createObjectStore('runners', { keyPath: 'id' })
    for (const index of ['qr_token', 'master_token', 'bib_number', 'order_code'] as const) runners.createIndex(index, index)
    const queue = d.createObjectStore('queue', { keyPath: 'client_event_id' })
    queue.createIndex('participant_id', 'participant_id')
    queue.createIndex('handed_over_at', 'handed_over_at')
    d.createObjectStore('meta')
  },
}))

// --------------------------------------------------------------- reading -----

const byBib = (list: ExpoRunner[]) => list.sort((a, b) => (a.bib_number ?? '~').localeCompare(b.bib_number ?? '~'))

export const findGroup = async (masterToken: string) =>
  byBib(await (await db()).getAllFromIndex('runners', 'master_token', masterToken))

/** Reads a QR: the bare token, or a pass link containing one. */
export async function findByCode(text: string): Promise<ExpoRunner[]> {
  const token = text.trim().split('/').pop() ?? ''
  if (!QR_TOKEN.test(token)) return []
  return token.startsWith('M') ? findGroup(token) : (await db()).getAllFromIndex('runners', 'qr_token', token)
}

/** Bib number, order number, or part of a name. */
export async function search(text: string): Promise<ExpoRunner[]> {
  const q = text.trim().toUpperCase()
  if (q.length < 2) return []
  const d = await db()
  const exact = [...await d.getAllFromIndex('runners', 'bib_number', q), ...await d.getAllFromIndex('runners', 'order_code', q)]
  if (exact.length) return byBib(exact)
  return byBib((await d.getAll('runners')).filter((r) => r.full_name.toUpperCase().includes(q))).slice(0, 30)
}

export async function overview() {
  const d = await db()
  const [runners, pending, stock, syncedAt] = await Promise.all([
    d.count('runners'), d.count('queue'), d.get('meta', 'stock'), d.get('meta', 'synced_at'),
  ])
  return { runners, pending, stock: (stock as StockRow[]) ?? [], syncedAt: (syncedAt as number) ?? null }
}

// --------------------------------------------------------------- writing -----

/** Saves handovers on this phone in one transaction: the event to send, and the runner's new state. */
export async function recordHandovers(events: HandoverEvent[]) {
  const tx = (await db()).transaction(['runners', 'queue'], 'readwrite', { durability: 'strict' })
  for (const e of events) {
    await tx.objectStore('queue').add(e)
    const r = await tx.objectStore('runners').get(e.participant_id)
    if (!r) continue
    if (e.bib_handed) r.bib_collected_at ??= e.handed_over_at
    if (e.tshirt_size) {
      r.tshirt_collected_at ??= e.handed_over_at
      r.distributed_size = e.tshirt_size
      r.tshirt_status = e.tshirt_size === r.tshirt_size ? 'DISTRIBUTED' : 'SWAPPED'
    }
    await tx.objectStore('runners').put(r)
  }
  await tx.done
}

// --------------------------------------------------------------- syncing -----

export interface SyncResult { conflicts: string[] } // runners already served at another counter
let syncing: Promise<SyncResult> | null = null

/** Sends queued handovers, then fetches changes. Calls made while one is running share it. */
export const sync = (token: string): Promise<SyncResult> =>
  (syncing ??= run(token).finally(() => { syncing = null }))

async function run(token: string): Promise<SyncResult> {
  const d = await db()
  const conflicts: string[] = []

  for (;;) {
    const events = await d.getAllFromIndex('queue', 'handed_over_at', undefined, 50)
    if (!events.length) break
    const { results } = await api<{ results: { client_event_id: string; participant_id: string; outcome: HandoverOutcome }[] }>(
      '/expo/handovers', { body: { events }, token })
    // Removed only after the server has confirmed each one. Resending is harmless.
    const tx = d.transaction('queue', 'readwrite')
    for (const r of results) await tx.store.delete(r.client_event_id)
    await tx.done
    for (const r of results) {
      if (r.outcome === 'CONFLICT' || r.outcome === 'NOT_ELIGIBLE')
        conflicts.push((await d.get('runners', r.participant_id))?.full_name ?? 'A runner')
    }
  }

  for (let first = true; ; first = false) {
    const cursor = ((await d.get('meta', 'cursor')) as string) ?? ''
    const page = await api<{ runners: ExpoRunner[]; stock: StockRow[]; cursor: string; more: boolean }>(
      `/expo/runners?cursor=${encodeURIComponent(cursor)}${first ? '&start=1' : ''}`, { token })
    const tx = d.transaction(['runners', 'queue', 'meta'], 'readwrite')
    for (const r of page.runners) {
      // A handover recorded a moment ago is newer than this copy; sending it will bring the runner back.
      if (!(await tx.objectStore('queue').index('participant_id').count(r.id))) await tx.objectStore('runners').put(r)
    }
    await tx.objectStore('meta').put(page.cursor, 'cursor')
    await tx.objectStore('meta').put(page.stock, 'stock')
    await tx.objectStore('meta').put(Date.now(), 'synced_at')
    await tx.done
    if (!page.more) return { conflicts }
  }
}

/** On sign-out: removes personal data from a borrowed phone. */
export async function wipe() {
  const tx = (await db()).transaction(['runners', 'queue', 'meta'], 'readwrite')
  await Promise.all([tx.objectStore('runners').clear(), tx.objectStore('queue').clear(), tx.objectStore('meta').clear()])
  await tx.done
}
