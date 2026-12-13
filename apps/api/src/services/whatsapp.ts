import type { Env } from '../env'

/**
 * One approved template is needed, with the same shape at every provider:
 *   Header: image (the master QR)
 *   Body:   {{1}} payer name  {{2}} event name  {{3}} order code  {{4}} bib list  {{5}} pass link
 */
export interface ConfirmationMessage {
  phone: string // 10 digits
  payerName: string
  eventName: string
  orderCode: string
  bibs: string
  passUrl: string
  qrImageUrl: string
}

export interface WhatsAppSender {
  /** Resolves to the provider's message id, throws if the message was not accepted. */
  sendConfirmation(m: ConfirmationMessage): Promise<string>
}

const bodyParams = (m: ConfirmationMessage) => [m.payerName, m.eventName, m.orderCode, m.bibs, m.passUrl]

async function post(url: string, headers: Record<string, string>, body: object): Promise<Record<string, any>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}: ${text.slice(0, 300)}`)
  try { return JSON.parse(text) } catch { return {} }
}

export function createWhatsApp(env: Env): WhatsAppSender {
  switch (env.WHATSAPP_PROVIDER) {
    case 'meta':
      return {
        async sendConfirmation(m) {
          const r = await post(
            `https://graph.facebook.com/${env.META_GRAPH_VERSION}/${env.META_PHONE_NUMBER_ID}/messages`,
            { authorization: `Bearer ${env.META_ACCESS_TOKEN}` },
            {
              messaging_product: 'whatsapp', to: `91${m.phone}`, type: 'template',
              template: {
                name: env.WHATSAPP_TEMPLATE, language: { code: env.WHATSAPP_TEMPLATE_LANG },
                components: [
                  { type: 'header', parameters: [{ type: 'image', image: { link: m.qrImageUrl } }] },
                  { type: 'body', parameters: bodyParams(m).map((text) => ({ type: 'text', text })) },
                ],
              },
            })
          return r.messages?.[0]?.id ?? 'accepted'
        },
      }
    case 'aisensy':
      return {
        async sendConfirmation(m) {
          // For AiSensy, WHATSAPP_TEMPLATE is the API campaign name.
          const r = await post('https://backend.aisensy.com/campaign/t1/api/v2', {}, {
            apiKey: env.AISENSY_API_KEY, campaignName: env.WHATSAPP_TEMPLATE, destination: `91${m.phone}`,
            userName: m.payerName, templateParams: bodyParams(m), media: { url: m.qrImageUrl, filename: `${m.orderCode}.png` },
          })
          return r.submitted_message_id ?? 'accepted'
        },
      }
    case 'interakt':
      return {
        async sendConfirmation(m) {
          const r = await post('https://api.interakt.ai/v1/public/message/', { authorization: `Basic ${env.INTERAKT_API_KEY}` }, {
            countryCode: '+91', phoneNumber: m.phone, type: 'Template', callbackData: m.orderCode,
            template: {
              name: env.WHATSAPP_TEMPLATE, languageCode: env.WHATSAPP_TEMPLATE_LANG,
              headerValues: [m.qrImageUrl], bodyValues: bodyParams(m),
            },
          })
          if (r.result === false) throw new Error(`Interakt refused the message: ${r.message}`)
          return r.id ?? 'accepted'
        },
      }
    case 'log':
      return {
        async sendConfirmation(m) {
          console.log(`[whatsapp:log] to 91${m.phone}: ${m.orderCode}, bibs ${m.bibs}, pass ${m.passUrl}`)
          return `log-${m.orderCode}`
        },
      }
  }
}
