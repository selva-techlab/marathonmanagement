import { z } from 'zod'

const url = z.url().transform((s) => s.replace(/\/$/, ''))

const schema = z.object({
  PORT: z.coerce.number().default(8787),
  HOST: z.string().optional(), // 127.0.0.1 keeps the API private behind the website (scripts/start.mjs)
  WEB_ORIGIN: url, // where the Next.js app is served
  PUBLIC_API_URL: url, // where this API is reachable from the internet (QR images)

  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).default(15),

  SUPABASE_URL: url,
  SUPABASE_SECRET_KEY: z.string().min(1),

  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(8),
  RAZORPAY_API_URL: url.default('https://api.razorpay.com'),

  // Encrypts Aadhaar numbers. Losing or changing it makes every stored number unreadable.
  AADHAAR_KEY: z.string().min(32, 'must be at least 32 characters'),
  CLIENT_IP_HEADER: z.string().optional(), // for rate limits: the header your host sets with the visitor's address

  VOLUNTEER_TOKEN_SECRET: z.string().min(32, 'must be at least 32 characters'),

  WHATSAPP_PROVIDER: z.enum(['log', 'meta', 'aisensy', 'interakt']).default('log'),
  WHATSAPP_TEMPLATE: z.string().default('registration_confirmed'),
  WHATSAPP_TEMPLATE_LANG: z.string().default('en'),
  META_GRAPH_VERSION: z.string().default('v24.0'),
  META_PHONE_NUMBER_ID: z.string().optional(),
  META_ACCESS_TOKEN: z.string().optional(),
  AISENSY_API_KEY: z.string().optional(),
  INTERAKT_API_KEY: z.string().optional(),
}).superRefine((e, ctx) => {
  const need: Record<string, (keyof typeof e)[]> = {
    log: [], meta: ['META_PHONE_NUMBER_ID', 'META_ACCESS_TOKEN'], aisensy: ['AISENSY_API_KEY'], interakt: ['INTERAKT_API_KEY'],
  }
  for (const key of need[e.WHATSAPP_PROVIDER]!)
    if (!e[key]) ctx.addIssue({ code: 'custom', path: [key], message: `required when WHATSAPP_PROVIDER=${e.WHATSAPP_PROVIDER}` })
})

export type Env = z.infer<typeof schema>

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  // An empty line in .env means "not set".
  const result = schema.safeParse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== '')))
  if (result.success) return result.data
  throw new Error('Invalid environment:\n' + result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'))
}
