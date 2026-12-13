import type { Sql } from '../db'
import type { Env } from '../env'
import type { WhatsAppSender } from './whatsapp'

const MAX_ATTEMPTS = 6

/**
 * Sends what the `notifications` outbox holds. A claim pushes next_attempt_at
 * into the future before sending, so several API instances never send the same
 * row at once, and a crash mid-send is retried after the back-off (1, 2, 4… min).
 */
export function createNotifier(sql: Sql, env: Env, whatsapp: WhatsAppSender) {
  let running: Promise<void> | null = null
  let again = false

  async function sendOne(job: { id: string; order_id: string; attempts: number }) {
    try {
      const [o] = await sql`
        select o.order_code, o.payer_name, o.payer_phone, o.master_qr_token, e.event_name,
          (select string_agg(p.bib_number, ', ' order by p.position) from participants p
            where p.order_id = o.id and p.state = 'CONFIRMED') as bibs
        from registration_orders o cross join event_settings e where o.id = ${job.order_id}`
      const bibs: string = o!.bibs ?? 'given at the expo'
      const messageId = await whatsapp.sendConfirmation({
        phone: o!.payer_phone, payerName: o!.payer_name, eventName: o!.event_name, orderCode: o!.order_code,
        bibs: bibs.length > 200 ? `${bibs.split(', ').length} bibs, see the pass` : bibs,
        passUrl: `${env.WEB_ORIGIN}/pass/${o!.master_qr_token}`,
        qrImageUrl: `${env.PUBLIC_API_URL}/qr/${o!.master_qr_token}.png`,
      })
      await sql`update notifications set status = 'SENT', sent_at = now(), provider_message_id = ${messageId}, last_error = null where id = ${job.id}`
    } catch (e) {
      console.error('[whatsapp] send failed', (e as Error).message)
      await sql`update notifications set last_error = ${(e as Error).message.slice(0, 500)},
        status = ${job.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'QUEUED'} where id = ${job.id}`
    }
  }

  async function drain() {
    do {
      again = false
      for (;;) {
        const jobs = await sql<{ id: string; order_id: string; attempts: number }[]>`
          update notifications set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => (2 ^ attempts)::int)
          where id in (select id from notifications where status = 'QUEUED' and next_attempt_at <= now()
                       order by next_attempt_at limit 10 for update skip locked)
          returning id, order_id, attempts`
        if (!jobs.length) break
        await Promise.all(jobs.map(sendOne))
      }
    } while (again)
  }

  /** Call after an order is confirmed, and on a timer for retries. Never throws. */
  function kick(): Promise<void> {
    if (running) { again = true; return running }
    running = drain().catch((e) => console.error('[whatsapp] outbox error', e)).finally(() => { running = null })
    return running
  }
  return { kick }
}
export type Notifier = ReturnType<typeof createNotifier>
